// Live disk-map viewer: treemap, recommendations, review dialogs, chat with
// the invoking agent, exact cleanup manifests, results and restore.
// All file names and agent text are rendered as text, never as HTML.
import { formatBytes, squarify } from '/treemap.mjs';
import { translate, localizeReason } from '/i18n.mjs';

const CATEGORIES = ['agent-history', 'your-files', 'build-output', 'dev-cache', 'system-apps', 'docker-vm', 'ai-models'];
const RISK_ICON = { safe: '✓', review: '?', protected: '–', blocked: '⛔', unassessed: '·' };
const MAP_TILES = 40;
const STATE_TIMEOUT_MS = 5000;
const STATE_WAIT_MS = 900;
const STATE_COALESCE_MS = 75;
const CHAT_STALL_MS = 30_000;
const CHAT_POLL_MS = 300;
const BROWSER_LABEL = { checking: 'connChecking', ready: 'connBrowserReady', timeout: 'connBrowserTimeout', lost: 'connBrowserLost', expired: 'connExpired', missing: 'connNoSession' };
const RELAY_STATE = {
  checking: ['connChecking', 'low'],
  available: ['connAvailable', 'medium'],
  waking: ['connWaking', 'medium'],
  unconfirmed: ['connUnconfirmed', 'low'],
  failed: ['connFailed', 'offline'],
  unsupported: ['connUnsupported', 'low'],
};

let locale = 'en';
const t = (key, vars = {}) => translate(locale, key, vars);
const reason = (text) => localizeReason(text, locale);
const fmt = (bytes) => (bytes === null || bytes === undefined ? t('unknown') : formatBytes(bytes, locale));
const $ = (id) => document.getElementById(id);

/** Build an element; strings become text nodes, never parsed HTML. */
function h(tag, attrs = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') element.className = value;
    else if (key === 'text') element.textContent = value;
    else if (key.startsWith('on')) element.addEventListener(key.slice(2), value);
    else if (key === 'style') Object.assign(element.style, value);
    else element.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) element.append(child instanceof Node ? child : String(child));
  return element;
}

const app = { viewer: null, state: null, seq: -1, tree: null, parentId: null, selectedId: null, treeAt: 0, treeKey: '', search: '', listCursor: 0, timer: null,
  drawer: null, pendingCleanup: new Map(),
  transport: { status: 'checking', lastConfirmedAt: null }, stateWait: false, stateRequest: 0, lastStateRequest: 0, treeRequest: 0 };
const outgoingChat = new Map();
let outgoingChatVersion = 0;

async function api(method, route, body, { signal } = {}) {
  const response = await fetch(route, {
    method,
    cache: 'no-store',
    signal,
    headers: { ...(app.viewer ? { Authorization: `Bearer ${app.viewer}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(error => {
    if (signal?.aborted) throw signal.reason;
    if (response.ok) throw error;
    return {};
  });
  if (!response.ok) throw Object.assign(new Error(data.error?.message ?? `HTTP ${response.status}`), { status: response.status, code: data.error?.code, data: data.error ?? {} });
  return data;
}

function banner(text) {
  $('banner').hidden = !text;
  $('banner').textContent = text ?? '';
}

function openDialog(dialog) {
  dialog.returnTo = document.activeElement;
  if (!dialog.open) dialog.showModal();
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('close', () => {
    if (dialog.countdown) clearInterval(dialog.countdown);
    dialog.returnTo?.focus?.();
  });
}

/** Home-relative display path for compact lists; dialogs keep the exact path. */
const shortPath = (target) => (app.state?.home && target.startsWith(`${app.state.home}/`) ? `~${target.slice(app.state.home.length)}` : target);
const candidateById = (id) => app.state?.candidates.find((candidate) => candidate.id === id)
  ?? app.state?.chatCandidates?.find(candidate => candidate.id === id) ?? null;
const live = () => app.state && !app.state.ended && !app.state.paused;
const browserReady = () => app.transport.status === 'ready';
const canReconnect = () => Boolean((app.viewer || app.bootstrapToken) && !app.redeemingViewer && !app.state?.ended && !['missing', 'expired'].includes(app.transport.status));

// ------------------------------------------------------------------ rendering

function applyStaticText() {
  document.documentElement.lang = locale;
  sessionStorage.setItem('disk-map-locale', locale);
  for (const element of document.querySelectorAll('[data-i18n]')) element.textContent = t(element.dataset.i18n);
  for (const element of document.querySelectorAll('[data-i18n-placeholder]')) element.placeholder = t(element.dataset.i18nPlaceholder);
  $('search').setAttribute('aria-label', t('search'));
  $('chat-input').setAttribute('aria-label', t('message'));
  $('crumbs').setAttribute('aria-label', t('breadcrumbs'));
  document.title = t('title');
  $('legend').replaceChildren(...CATEGORIES.map((category) => h('li', {}, h('i', { class: `cat-${category}`, 'aria-hidden': 'true' }), t(`cat_${category.replace(/-/g, '_')}`))));
}

function renderStatus() {
  const state = app.state;
  const status = $('status');
  $('root').textContent = state.root;
  if (state.ended) status.textContent = t('ended');
  else if (state.paused) status.textContent = t('paused');
  else if (state.phase === 'scanning') status.textContent = t('scanning', { n: (state.progress?.entries ?? 0).toLocaleString(locale), bytes: fmt(state.progress?.allocatedBytes ?? '0') });
  else if (state.phase === 'cleaning') status.textContent = t('cleaning');
  else if (state.phase === 'cancelled') status.textContent = t('cancelled');
  else if (state.phase === 'failed') status.textContent = t('failed');
  else {
    const coverage = state.coverage;
    const gaps = coverage.denied + coverage.mounts;
    status.textContent = `${t('scanned', { r: state.revision })}${!coverage.complete || gaps ? ` · ${t('partial', { n: gaps })}` : ''}`;
  }
}

/** Translate evidence from the disk-map service, keeping a relay route distinct from a consumer. */
function codexStatus() {
  if (!browserReady() || app.state?.paused || app.state?.ended) return ['connUnknown', 'low'];
  const agent = app.state?.agent;
  const connection = agent?.connection;
  if (connection?.consumer === 'working') return ['connWorking', 'full'];
  if (connection?.consumer === 'listening') return ['connListening', 'full'];
  if (connection?.relay) return RELAY_STATE[connection.relay] ?? RELAY_STATE.unsupported;
  return agent?.connected && agent.lastSeenAt ? ['connLegacy', 'medium'] : RELAY_STATE.unsupported;
}

function contactLabel(timestamp, key) {
  const time = new Date(timestamp ?? '');
  return Number.isNaN(time.valueOf()) ? t('connNoContact') : t(key, { time: time.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', second: '2-digit' }) });
}

function setText(id, value) {
  const node = $(id);
  if (node.textContent !== value) node.textContent = value;
}

/** Keep the badge and its popover in sync without rebuilding the focused controls. */
function renderConnection() {
  const state = app.state;
  const [codexLabel, strength] = codexStatus();
  const browserLabel = state?.ended ? 'chatEnded' : BROWSER_LABEL[app.transport.status];
  const stateLabel = state?.ended ? 'chatEnded' : !browserReady() ? browserLabel : state?.paused ? 'chatPaused' : codexLabel;
  const badge = $('agent');
  badge.dataset.signal = state?.ended || (!browserReady() && app.transport.status !== 'checking') ? 'offline' : strength;
  setText('agent-label', t(stateLabel));
  setText('agent-announcement', t(stateLabel));
  setText('conn-browser', t(browserLabel));
  setText('conn-browser-time', contactLabel(app.transport.lastConfirmedAt, 'connLastBrowser'));
  setText('conn-codex', t(codexLabel));
  const connection = state?.agent.connection;
  const lastAgentContact = connection ? connection.lastConsumerAt : state?.agent.lastSeenAt;
  setText('conn-codex-time', contactLabel(lastAgentContact, 'connLastAgent'));
  $('conn-relay-time').hidden = !connection?.lastCheckedAt;
  if (connection?.lastCheckedAt) setText('conn-relay-time', contactLabel(connection.lastCheckedAt, 'connLastCheck'));
  const recovery = state?.ended ? t('chatEndedHelp') :
    app.transport.status === 'expired' ? t('expired') :
    app.transport.status === 'missing' ? t('noSession') :
    app.reconnectNote || (
    state?.paused ? t('pausedHelp') :
    !browserReady() && app.transport.status !== 'checking' ? t('chatConnectionHelp') :
    ['connFailed', 'connUnconfirmed'].includes(codexLabel) ? t('reconnect') :
    codexLabel === 'connUnsupported' ? t(connection ? 'connWakeUnavailable' : 'connLegacyHelp') : '');
  $('conn-detail').hidden = !recovery;
  setText('conn-detail', recovery);
  const label = app.reconnecting ? 'connRetrying' : state?.paused && browserReady() ? 'resume' : 'connRetry';
  for (const id of ['conn-retry', 'chat-resume', 'resume', 'tool-reconnect']) {
    const button = $(id);
    button.disabled = !canReconnect();
    button.setAttribute('aria-disabled', String(Boolean(app.reconnecting) || !canReconnect()));
    if (id !== 'resume') setText(id, t(label));
  }
  const recoverHere = state?.paused || !browserReady() || ['connFailed', 'connUnconfirmed', 'connUnsupported'].includes(codexLabel);
  $('chat-resume').hidden = !canReconnect() || !recoverHere;
}

function renderAgent() {
  renderConnection();
  renderMessages();
  renderChatProgress();
  if (!app.state) {
    for (const id of ['cleanup', 'select-safe', 'rescan', 'export', 'end', 'developer-storage', 'chat-input', 'chat-send']) $(id).disabled = true;
    renderMap();
    return;
  }
  $('agent-help').hidden = !browserReady() || app.state.paused || app.state.ended;
  setText('agent-help', t('onHelp'));
  $('resume').hidden = !app.state.paused;
  renderFooter();
  $('developer-storage').disabled = !browserReady() || app.state.phase !== 'complete';
  if ($('tool-dialog').open) toolActions();
}

function renderCards() {
  const summary = app.state.summary;
  $('c-free').textContent = fmt(summary.freeBytes);
  $('c-free-note').textContent = summary.totalBytes ? t('of', { total: fmt(summary.totalBytes) }) : '';
  $('c-safe').textContent = fmt(summary.safe.bytes);
  $('c-safe-note').textContent = t('items', { n: summary.safe.count });
  $('c-review').textContent = fmt(summary.review.bytes);
  $('c-review-note').textContent = t('items', { n: summary.review.count });
  $('c-unaccounted').textContent = fmt(summary.unaccountedBytes);
  $('c-unaccounted-note').textContent = t(summary.accountingStatus === 'allocated-exceeds-volume' ? 'allocationMismatch' : summary.accountingStatus === 'incomplete' ? 'incompleteAccounting' : 'outsideScan');
}

function riskBadge(risk) {
  if (!risk) return null;
  return h('span', { class: `badge ${risk}` }, h('span', { 'aria-hidden': 'true' }, RISK_ICON[risk]), t(`risk_${risk}`));
}

/** Git checkout eligibility replaces the generic directory classification on map tiles and list rows. */
function mapRisk(entry, worktree) {
  if (worktree) return canStageWorktree(worktree) ? 'review' : 'blocked';
  return entry.worktreeScope ? null : entry.risk;
}

function operationLabel(candidate) {
  if (candidate.operation === 'cli') return candidate.command ?? t('cli');
  if (candidate.operation === 'trash' || candidate.risk === 'review') return t('trash');
  if (candidate.operation === 'remove') return t('remove');
  return candidate.recipe ?? '';
}

async function setSelected(ids, selected, { stageTrash = false, decision = null, ifDecision, revision = app.state.revision } = {}) {
  let failure = null;
  try {
    const base = { scanId: app.state.scanId, revision };
    if (stageTrash) await api('POST', '/api/stage-trash', { ...base, candidateId: ids[0] });
    else if (decision) {
      const query = new URLSearchParams({ ifDecision: ifDecision ?? 'none' });
      const result = await api('POST', `/api/decisions?${query}`, { candidateId: ids[0], revision, choice: decision });
      // Readiness checks can refuse a decision in an otherwise successful response.
      if (result.ok === false || (decision === 'trash' && result.selected !== true)) {
        throw new Error(result.reason ?? t('cleanupUnavailable'));
      }
    } else await api('POST', '/api/selection', { ...base, candidateIds: ids, selected });
  } catch (error) {
    failure = reason(error.message);
    banner(failure);
  }
  await refresh();
  return failure;
}

function recRow(candidate) {
  const kept = candidate.decision === 'keep';
  return h('div', { class: 'rec', 'data-candidate': candidate.id },
    cleanupControl(candidate, { checkboxOnly: true }) ?? h('span'),
    h('div', {}, h('button', { type: 'button', class: 'title', onclick: () => openDrawer(candidate.id) }, candidate.purpose || candidate.name),
      h('div', { class: 'meta' }, kept ? reason(candidate.cleanupReason) : operationLabel(candidate)),
      h('div', { class: 'meta' }, shortPath(candidate.path))),
    h('span', { class: 'size' }, fmt(candidate.allocatedBytes)));
}

function renderRecs() {
  const candidates = app.state.candidates;
  const container = $('recs');
  const group = (label, tone, list) => {
    if (!list.length) return [];
    const total = list.reduce((sum, candidate) => sum + BigInt(candidate.allocatedBytes), 0n);
    return [h('div', { class: 'group-head' }, h('span', { class: `pill ${tone}` }, label), h('span', { class: 'sub' }, fmt(String(total)))), ...list.map(recRow)];
  };
  const safe = candidates.filter((candidate) => candidate.risk === 'safe');
  const review = candidates.filter((candidate) => candidate.risk === 'review');
  const waiting = candidates.filter((candidate) => candidate.risk === 'unassessed');
  const blocked = candidates.filter((candidate) => candidate.risk === 'protected' || candidate.risk === 'blocked');
  const nodes = [
    ...group(t('safeGroup'), 'safe', safe),
    ...group(t('reviewGroup'), 'review', review),
    ...group(t('waitingGroup'), 'muted', waiting),
  ];
  if (blocked.length) {
    nodes.push(h('details', { class: 'blocked' }, h('summary', {}, t('blockedGroup', { n: blocked.length })), ...blocked.map((candidate) => h('div', { class: 'rec' }, h('span', {}, riskBadge(candidate.risk)), h('div', {}, h('button', { type: 'button', class: 'title', onclick: () => openDrawer(candidate.id) }, candidate.name), h('div', { class: 'meta' }, reason(candidate.reason))), h('span', { class: 'size' }, fmt(candidate.allocatedBytes))))));
  }
  container.replaceChildren(...(nodes.length ? nodes : [h('p', { class: 'sub' }, t('noItems'))]));
}

function renderFooter() {
  const summary = app.state.summary.selected;
  const tools = selectedToolItems();
  const count = summary.count + tools.length;
  const knownBytes = tools.reduce((total, item) => total + BigInt(item.bytes ?? 0), BigInt(summary.allocatedBytes ?? 0));
  const bytes = tools.some(item => item.bytes == null)
    ? knownBytes ? t('atLeast', { bytes: fmt(knownBytes) }) : t('unknown') : fmt(knownBytes);
  const rec = !tools.length && summary.reclaimableBytes !== null ? fmt(summary.reclaimableBytes) : t('unknown');
  $('sel-summary').textContent = count ? t('selected', { n: count, bytes, rec }) : t('noSelection');
  const pending = app.pendingCleanup.size || preparingTools || (toolSelection.size && (loadingTools || !currentToolInventory()));
  const blockedReason = !browserReady() ? t(BROWSER_LABEL[app.transport.status]) : !live() ? t(app.state.paused ? 'paused' : 'ended') :
    app.state.phase !== 'complete' ? $('status').textContent : pending ? t('checkingCleanup') : !count ? t('noSelection') : null;
  for (const control of document.querySelectorAll('input[data-worktree-path]')) {
    const checkedItem = currentWorktree(control.dataset.worktreePath);
    control.disabled = !checkedItem || !canStageWorktree(checkedItem) || !canChooseCleanup() || preparingTools || loadingTools;
    control.checked = pendingWorktree?.paths.has(control.dataset.worktreePath)
      ? pendingWorktree.selected : Boolean(checkedItem && toolSelection.has(checkedItem.index));
  }
  for (const tile of document.querySelectorAll('.tile[data-worktree-path]')) {
    const item = currentWorktree(tile.dataset.worktreePath);
    if (item && toolSelection.has(item.index)) tile.dataset.staged = 'true';
    else delete tile.dataset.staged;
  }
  $('cleanup').disabled = Boolean(blockedReason);
  $('cleanup').title = blockedReason ?? '';
  $('select-safe').disabled = !browserReady() || !live() || !app.state.candidates.some((candidate) => candidate.risk === 'safe' && !candidate.selected);
  $('export').disabled = !browserReady();
  $('end').disabled = !browserReady() || app.state.ended;
  $('rescan').disabled = !browserReady() || !live() || app.state.phase === 'scanning' || app.state.phase === 'cleaning';
  $('context-clear').disabled = !live();
  $('finish').disabled = !browserReady() || app.state.ended;
  $('restore-trash').disabled = !browserReady() || !live() || !app.state.outcomes.some(item => item.operation === 'trash' && item.status === 'succeeded' && !item.restored);
}

/**
 * Follow new messages after the composer and choices take their final layout.
 * Keep the scroll position when the reader has moved away from the newest message.
 *
 * @example
 * keepChatPosition(renderChatProgress);
 */
function keepChatPosition(update, { followLatest = false } = {}) {
  const list = $('messages');
  const thread = list.parentElement;
  const top = thread.scrollTop;
  const follow = followLatest || !list.children.length || thread.scrollHeight - thread.clientHeight - top <= 8;
  update();
  thread.scrollTop = follow ? thread.scrollHeight : top;
  updateQuestionShortcut();
}

/**
 * Offer a way back to the open question while the reader is browsing older replies.
 * Scrolling and viewer updates use the last line so long questions also work in small windows.
 *
 * @example
 * updateQuestionShortcut();
 */
function updateQuestionShortcut() {
  const message = document.querySelector('#messages [aria-current="true"]');
  const button = $('show-question');
  if (!message || $('chat-progress').dataset.state !== 'reply') {
    button.hidden = true;
    return;
  }
  const thread = $('messages').parentElement.getBoundingClientRect();
  const end = message.getBoundingClientRect().bottom;
  button.hidden = end >= thread.top && end <= thread.bottom + 2;
}

$('messages').parentElement.addEventListener('scroll', updateQuestionShortcut, { passive: true });
window.addEventListener('resize', updateQuestionShortcut);
$('show-question').addEventListener('click', () => {
  const message = document.querySelector('#messages [aria-current="true"]');
  if (!message) return;
  const thread = $('messages').parentElement;
  thread.scrollTop += message.getBoundingClientRect().bottom - thread.getBoundingClientRect().bottom + 4;
  $('chat-input').focus({ preventScroll: true });
  updateQuestionShortcut();
});

/**
 * Show the original submission until the same ID arrives from the local runtime.
 * A timed-out POST can already have been accepted, so the server copy always wins.
 *
 * @example
 * const latest = chatMessages().at(-1);
 */
function chatMessages() {
  const received = app.state?.chat ?? [];
  for (const message of received) outgoingChat.delete(message.id);
  return [...received, ...[...outgoingChat.values()].map(({ message }) => ({
    ...message, stale: message.revision !== app.state?.revision,
  }))];
}

/**
 * Give a consultation finding the same cleanup control and checked state as the map.
 * Current eligibility comes from the scan rather than the assistant's wording.
 *
 * @example
 * cards.append(chatFinding(candidate));
 */
function chatFinding(item) {
  const worktree = currentWorktree(item.path);
  const gitScope = item.worktreeScope || item.type === 'worktree';
  const purpose = item.purpose || (gitScope ? t('worktreePurpose') : null);
  const eligible = worktree ? canStageWorktree(worktree) : !gitScope && canStageCandidate(item);
  const decision = worktree?.decision ?? item.decision;
  const verdict = decision === 'keep' ? 'chatVerdictKeep' : eligible ? 'chatVerdictAvailable' :
    gitScope ? worktree?.blocked ? 'chatVerdictBlocked' : 'chatVerdictWorktrees' : {
      protected: 'chatVerdictProtected', blocked: 'chatVerdictBlocked',
    }[item.risk] ?? 'chatVerdictUnknown';
  return h('div', { class: 'chat-finding' },
    item.id ? h('button', { type: 'button', class: 'chat-finding-path mono link', title: item.path,
      'aria-label': item.name, onclick: () => openDrawer(item.id) }, chatPathLabel(shortPath(item.path))) :
      h('span', { class: 'chat-finding-path mono', title: item.path }, shortPath(item.path)),
    purpose ? h('span', { class: 'chat-finding-purpose' }, purpose) : null,
    h('div', { class: 'chat-finding-verdict' }, h('strong', {}, t(verdict)), cleanupControl(item)));
}

/**
 * Update each bubble by ID so public text, the final reply, and nearby controls stay in place.
 * Keep the scroll position managed by {@link keepChatPosition}.
 *
 * @example
 * keepChatPosition(renderMessages);
 */
function renderMessages() {
  const list = $('messages');
  const actionDisabled = !live() || !browserReady() || Boolean(app.sending);
  const renderKey = `${locale}:${app.seq}:${outgoingChatVersion}:${inventory?.id}:${inventory?.worktreeReviewVersion}:${actionDisabled}:${app.state?.ended}`;
  if (list.chatRenderKey === renderKey) return;
  list.chatRenderKey = renderKey;
  const messages = chatMessages();
  const questionId = activeChatQuestion()?.id;
  const known = new Map([...list.children].map(node => [node.dataset.message, node]));
  $('chat-empty').hidden = messages.length > 0;
  let cursor = list.firstChild;
  for (const message of messages) {
    const bubble = known.get(message.id) ?? h('li', { class: `msg ${message.role}`, 'data-message': message.id });
    known.delete(message.id);
    const agent = message.role === 'agent';
    const current = message.id === questionId;
    const updates = message.updates?.filter(update => !message.text.trimStart().startsWith(update.trim())) ?? [];
    const findings = agent && !message.stale ? (message.candidateIds ?? []).map(candidateById).filter(Boolean) : [];
    if (agent && !message.stale && message.replyTo && message.status !== 'streaming') {
      const asked = messages.find(entry => entry.id === message.replyTo);
      for (const row of asked?.worktrees ?? []) {
        if (!findings.some(finding => finding.path === row.path)) findings.push(row);
      }
    }
    const source = app.state && !('outstandingQuestionId' in app.state) && agent ? legacyQuestion(message.text).text : message.text;
    const badSend = message.clientState === 'failed';
    const pending = message.status === 'pending' && !message.stale && !app.state?.ended;
    const streaming = message.status === 'streaming' && !message.stale && !app.state?.ended && !app.state?.paused;
    const signature = JSON.stringify([locale, message, current, findings, findings.length ? inventory?.id : null, (findings.length || badSend) ? actionDisabled : null, pending, streaming]);
    if (bubble.chatSignature !== signature) {
      bubble.chatSignature = signature;
      if (current) bubble.setAttribute('aria-current', 'true');
      else bubble.removeAttribute('aria-current');
      bubble.dataset.phase = streaming ? 'streaming' : message.clientState ?? message.status ?? 'answered';
      bubble.replaceChildren(
        h('span', { class: 'who' }, t(agent ? 'agent' : 'you')),
        message.context?.length || message.worktrees?.length ? h('span', { class: 'message-context' },
          ...(message.context ?? []).map(ref => contextChip(ref)),
          ...(message.worktrees ?? []).map(ref => contextChip(ref))) : '',
        updates.length ? h('div', { class: 'message-updates', 'aria-live': 'off' },
          ...updates.map(update => h('div', { class: 'message-update' }, update))) : '',
        source,
        streaming && !updates.length ? h('span', { class: 'who' }, t('chatWorking')) : '',
        ...findings.map(chatFinding),
        pending ? h('span', { class: 'who' }, t(deliveryLabel(message))) : '',
        badSend && !message.stale ? h('button', {
          type: 'button', class: 'chat-send-retry', disabled: actionDisabled, onclick: () => retryChatSend(message.id),
        }, t('chatRetrySend')) : '',
        message.stale ? h('span', { class: 'who' }, t(agent ? 'staleReply' : 'chatStaleMessage')) : '',
      );
    }
    if (cursor !== bubble) list.insertBefore(bubble, cursor);
    cursor = bubble.nextSibling;
  }
  for (const bubble of known.values()) bubble.remove();
}

function renderChat() {
  const context = $('context');
  const refs = app.state.chatContext ?? [];
  const worktrees = worktreeDraft?.items ?? [];
  context.hidden = !(refs.length || worktrees.length);
  const starters = $('starters');
  starters.hidden = Boolean(activeChatQuestion() || worktrees.length || (app.state.chat.length && !refs.length));
  const prompts = refs.length ? ['folderPurpose', 'folderImpact'] : ['largestQuestion', 'cleanupQuestion'];
  starters.replaceChildren(...prompts.map(key => h('button', { type: 'button', disabled: !live(), onclick: () => {
    const input = $('chat-input');
    input.value = input.value.trim() ? input.value.trimEnd() + ' ' + t(key) : t(key);
    input.focus();
  } }, t(key))));
  $('context-text').replaceChildren(
    ...refs.map(ref => contextChip(ref, () => changeContext('remove', ref.id))),
    ...worktrees.map(ref => contextChip(ref, () => {
      worktreeDraft.items = worktreeDraft.items.filter(item => item.path !== ref.path);
      keepChatPosition(renderChat);
    })));
  $('context-clear').hidden = refs.length + worktrees.length < 2;
}

/**
 * Read the explicit reply marker and final plain-text option list used by older
 * sessions. Keep the exact option text for the ordinary chat endpoint.
 */
function legacyQuestion(text) {
  const marker = /^(?:【返信をお願いします】|\[Reply requested\])\s*/i.exec(text);
  if (!marker) return { text, options: [], requested: /[?？](?=\s|$|[」』）\])])/u.test(text) };
  const body = text.slice(marker[0].length);
  const match = /\r?\n\r?\n(?:選択肢|Options)\r?\n(.+)$/is.exec(body);
  const lines = match?.[1].trimEnd().split(/\r?\n/) ?? [];
  const options = lines.length >= 2 && lines.length <= 6 && lines.every(line => /^- \S.{0,119}$/u.test(line))
    ? lines.map(line => line.slice(2)) : [];
  return { requested: true, text: options.length ? body.slice(0, match.index) : body, options };
}

function activeChatQuestion() {
  if (!app.state || app.state.ended) return null;
  const { chat, revision, outstandingQuestionId } = app.state;
  if ('outstandingQuestionId' in app.state) {
    return chat.find(item => item.id === outstandingQuestionId && !item.stale && item.revision === revision) ?? null;
  }
  const latest = chat.findLast(item => !item.stale && item.revision === revision);
  if (latest?.role !== 'agent') return null;
  const legacy = legacyQuestion(latest.text);
  return (latest.expectsReply ?? legacy.requested) ? { ...latest, replyOptions: legacy.options } : null;
}

/** Report receipt only when the service can tie mailbox delivery to this exact message. */
function deliveryLabel(message) {
  if (message.clientState === 'sending') return 'chatSending';
  if (message.clientState === 'failed') return 'chatSendFailed';
  if (message.delivery === 'claimed' || message.delivery === 'acknowledged') return 'chatDelivered';
  if (message.delivery === 'queued' || message.clientState === 'accepted' || (!message.delivery && !app.state.agent.connected)) return 'chatQueued';
  return 'chatSent';
}

/** Return the newest pending submission still bound to the current scan. */
function pendingChat() {
  return chatMessages().findLast(message => message.role === 'user' && !message.stale && message.status === 'pending' && message.clientState !== 'failed');
}

function chatProgress(question) {
  const state = app.state;
  if (state?.ended) return ['ended', 'chatEnded', t('chatEndedHelp')];
  const pending = pendingChat();
  const since = pending?.createdAt;
  if (!browserReady()) {
    const { status } = app.transport;
    const help = status === 'expired' ? 'expired' : status === 'missing' ? 'noSession' : status === 'checking' ? null : 'chatConnectionHelp';
    return [status === 'checking' ? 'connecting' : 'disconnected', BROWSER_LABEL[status], help ? t(help) : '', since];
  }
  if (state?.paused) return ['paused', 'chatPaused', t('pausedHelp')];
  if (app.sending && pending?.clientState === 'sending') return ['sending', 'chatSending', '', since];
  const failed = [...outgoingChat.values()].findLast(({ message }) => message.clientState === 'failed' && message.revision === state.revision);
  if (app.sendError) return ['error', 'chatSendFailed', reason(app.sendError)];
  const [codexLabel] = codexStatus();
  if (pending) {
    const claimed = pending.claimedAt || (pending.origin === 'host' ? since : '');
    const lastUpdate = pending.workedAt || claimed;
    const recent = lastUpdate && Date.now() - Date.parse(lastUpdate) < CHAT_STALL_MS;
    if (recent && (pending.workedAt || pending.origin === 'host' || pending.delivery !== 'queued')) {
      return ['working', pending.workedAt ? 'chatWorking' : 'chatDelivered', '', since];
    }
    const queued = deliveryLabel(pending) === 'chatQueued';
    const awaitingHost = ['connUnconfirmed', 'connFailed', 'connUnsupported'].includes(codexLabel);
    if (awaitingHost && (claimed || Date.now() - Date.parse(since) >= CHAT_STALL_MS)) {
      return ['delayed', 'chatDelayed', t('chatWaitingForHost'), since];
    }
    if (!recent && lastUpdate) return ['delayed', 'chatDelayed', t('chatNoRecentUpdate'), since];
    return [queued ? 'queued' : 'pending', deliveryLabel(pending), codexLabel === 'connWaking' ? t(codexLabel) : '', since];
  }
  if (failed) return ['error', 'chatSendFailed', reason(failed.error)];
  const codexUnconfirmed = ['connFailed', 'connUnconfirmed', 'connUnsupported'].includes(codexLabel);
  if (question) return ['reply', 'chatReply', codexUnconfirmed ? t('chatOfflineReply') : ''];
  if (state.phase === 'scanning') return ['scanning', 'chatScanning'];
  if (codexLabel === 'connFailed') return ['disconnected', codexLabel, t('reconnect')];
  return ['ready', 'chatReady'];
}

/** Show the current conversation state separately from the agent connection badge. */
function renderChatProgress() {
  const question = activeChatQuestion();
  const [state, label, detail = '', startedAt] = chatProgress(question);
  const progress = $('chat-progress');
  const statusLabel = $('chat-progress-label');
  const statusDetail = $('chat-progress-detail');
  progress.hidden = false;
  progress.dataset.state = state;
  // State polling must not repeatedly announce the same live-region text.
  if (statusLabel.textContent !== t(label)) statusLabel.textContent = t(label);
  if (statusDetail.textContent !== detail) statusDetail.textContent = detail;
  $('chat-progress-elapsed').dataset.startedAt = startedAt ?? '';
  updateChatElapsed();
  const input = $('chat-input');
  input.disabled = !live();
  $('chat-send').disabled = !live() || !browserReady() || Boolean(app.sending);
  input.placeholder = t(question ? 'chatReplyPrompt' : 'ask');

  const options = question?.replyOptions ?? [];
  const disabled = !live() || !browserReady() || Boolean(app.sending);
  const group = $('chat-options');
  group.hidden = !options.length;
  group.setAttribute('aria-label', t('chatOptions'));
  const choices = JSON.stringify([question?.id, options]);
  if (choices !== group.dataset.choices) {
    group.dataset.choices = choices;
    group.replaceChildren(...options.map((text, index) => h('button', {
      type: 'button', 'aria-disabled': String(disabled), onclick: () => chooseChatReply(question.id, index),
    }, text)));
  } else {
    for (const button of group.children) button.setAttribute('aria-disabled', String(disabled));
  }
}

/** Update visible elapsed time without re-announcing the live status every second. */
function updateChatElapsed() {
  const elapsed = $('chat-progress-elapsed');
  const start = Date.parse(elapsed.dataset.startedAt);
  elapsed.hidden = Number.isNaN(start);
  if (elapsed.hidden) return;
  const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  setText('chat-progress-elapsed', t('chatElapsed', { time }));
}
window.setInterval(updateChatElapsed, 1000);

/**
 * Preserve the final component when an attachment or clickable finding needs to fit a narrow row.
 * {@link contextChip} and {@link chatFinding} keep the exact path in their title.
 *
 * @example
 * chatPathLabel('~/Documents/Example/preview.mov');
 */
function chatPathLabel(label) {
  const leafStart = label.lastIndexOf('/') + 1;
  return h('bdi', { class: 'chat-path-label' },
    leafStart ? h('span', {}, label.slice(0, leafStart)) : null,
    h('span', { class: 'path-name' }, label.slice(leafStart)));
}

/**
 * Display the same scanned path in a message and in the editable attachment list.
 * Only the composer lets the user detach a reference.
 */
function contextChip(ref, remove) {
  // Keep a checkout's unique suffix readable when several belong to the same repository.
  const label = ref.type === 'worktree'
    ? `${ref.group === 'otherWorktrees' ? t(ref.group) : ref.group} · ${ref.path.split('/').slice(-2).join('/')}`
    : shortPath(ref.path);
  return h('span', { class: 'context-chip', title: ref.path },
    h('span', { 'aria-hidden': 'true' }, ref.kind === 'file' ? '📄' : '📁'),
    chatPathLabel(label),
    remove ? h('button', { type: 'button', disabled: !live(), 'aria-label': t('detach', { name: ref.type === 'worktree' ? label : ref.name }), onclick: remove }, '×') : null);
}

/**
 * Share one explicit composer attachment change with the invoking agent.
 * Opening a directory for inspection leaves the draft and its attachments intact.
 */
async function changeContext(action, id) {
  try {
    await api('POST', '/api/chat-context', { scanId: app.state.scanId, revision: app.state.revision, action, ...(id ? { candidateId: id } : {}) });
    await refresh();
    if (action === 'add') {
      $('drawer').close();
      $('chat-input').focus();
    }
  } catch (error) {
    banner(reason(error.message));
  }
}

function renderResults() {
  const outcomes = app.state.outcomes;
  $('results').hidden = !outcomes.length && !app.state.metrics;
  const completion = app.state.completion;
  $('completion-summary').textContent = completion ? t('completion', completion.counts) : '';
  $('completion-actions').hidden = !completion || app.state.ended;
  $('continue').disabled = !live();
  const metrics = app.state.metrics;
  $('metrics').replaceChildren(...(metrics ? ['representedBytes', 'estimatedReclaimableBytes', 'permanentCleanupBytes', 'trashMovedBytes', 'cliReportedBytes', 'observedFreeDeltaBytes'].flatMap((key) => [h('span', { class: 'sub' }, t(`m_${key}`)), h('b', {}, fmt(metrics[key]))]) : []));
  $('outcomes').replaceChildren(...[...outcomes].reverse().map((outcome) => h('div', { class: 'outcome', 'data-operation': outcome.operationId },
    h('span', { class: `badge status-${outcome.status}` }, t(`status_${outcome.status}`)),
    h('div', {}, h('div', { class: 'path mono' }, outcome.path), h('div', { class: 'sub' }, `${t(outcome.operation === 'restore' ? 'restoreOp' : outcome.operation ?? 'unknown')} · ${reason(outcome.reason)}`), outcome.trashPath ? h('div', { class: 'sub mono' }, outcome.trashPath) : null, outcome.recoveryPath ? h('div', { class: 'sub mono' }, outcome.recoveryPath) : null),
    outcome.operation === 'trash' && outcome.status === 'succeeded' && outcome.trashPath && !outcome.restored ? h('button', { type: 'button', disabled: !live(), onclick: () => requestRestore(outcome.operationId, 'original') }, t('restore')) : h('span'))));
}

function render() {
  renderStatus();
  renderCards();
  renderRecs();
  renderResults();
  keepChatPosition(() => {
    renderChat();
    renderAgent();
  });
  renderDrawerCleanup();
  syncCleanupControls();
  if (app.state.completion && app.announcedPlan !== app.state.completion.planId) {
    app.announcedPlan = app.state.completion.planId;
    banner(t('completion', app.state.completion.counts));
  }
  if (app.state.recovered?.length && !app.recoveredShown) {
    app.recoveredShown = true;
    banner(t('recovered', { n: app.state.recovered.length }));
  }
}

// ------------------------------------------------------------------ map

const cleanupEntry = (entry) => ({ ...entry, ...candidateById(entry.id) });
const canChooseCleanup = () => browserReady() && live() && app.state.phase === 'complete';
const canStageCandidate = item => item.decision !== 'keep' && (item.canStageTrash || ['safe', 'review'].includes(item.risk));
const canReviseKeep = item => item.risk === 'review' && item.decision === 'keep';
const canStageWorktree = item => item.decision !== 'keep' && (selectableTool(item) || (item.blocked === 'wtIgnored' && item.review));

/**
 * Keep checkboxes synchronized when the same target appears in several views.
 * A provisional check is read from the server before its controls are re-enabled.
 *
 * @example
 * syncCleanupControls();
 */
function syncCleanupControls() {
  for (const control of document.querySelectorAll('[data-cleanup-id]')) {
    const id = control.dataset.cleanupId;
    const pending = app.pendingCleanup.has(id);
    control.disabled = !canChooseCleanup() || pending;
    if (control.type === 'checkbox' && !pending) {
      control.checked = candidateById(id)?.selected ?? control.defaultChecked;
    }
  }
}

/**
 * Select or unselect an exact item using the service's current revision.
 * Unassessed items run the live Trash checks on their first deliberate check.
 *
 * @example
 * await toggleCleanup(entry, true);
 */
async function toggleCleanup(item, selected, { keep = false } = {}) {
  if (!canChooseCleanup() || app.pendingCleanup.has(item.id) || !(canStageCandidate(item) || selected && canReviseKeep(item))) return;
  const decision = keep ? 'keep' : selected && item.risk === 'review' && item.decision !== 'trash' ? 'trash' : null;
  app.pendingCleanup.set(item.id, selected);
  if (app.drawer?.id === item.id) {
    if (app.drawer.error && $('banner').textContent === app.drawer.error) banner(null);
    app.drawer.error = null;
  }
  renderDrawerCleanup();
  syncCleanupControls();
  renderFooter();
  try {
    const failure = await setSelected([item.id], selected, {
      stageTrash: item.canStageTrash && selected, decision, ifDecision: item.decision, revision: item.revision,
    });
    if (app.drawer?.id === item.id) app.drawer.error = failure;
  } finally {
    app.pendingCleanup.delete(item.id);
    renderDrawerCleanup();
    syncCleanupControls();
    renderFooter();
  }
}

/**
 * Render an exact-target action for map entries, the detail drawer and chat.
 * Selected state always comes from the shared cleanup candidates.
 *
 * @example
 * listCell.append(cleanupControl(entry));
 */
function cleanupControl(entry, { checkboxOnly = false, drawer = false } = {}) {
  const item = cleanupEntry(entry);
  if (item.rolledUp) return null;
  const attrs = { 'data-cleanup-id': item.id || null, disabled: !canChooseCleanup() || app.pendingCleanup.has(item.id) };
  const worktree = currentWorktree(item.path);
  const scope = item.type === 'worktree' ? 'checkout' : item.worktreeScope;
  if (scope || worktree) {
    if (scope === 'collection' && drawer) {
      const { eligible, selected } = worktreeCollection(item.path);
      const all = eligible.length > 0 && selected === eligible.length;
      return h('button', { type: 'button', class: all ? 'cleanup-choice' : 'primary',
        disabled: !eligible.length || !canChooseCleanup() || preparingTools || loadingTools,
        onclick: () => setWorktreeSelection(eligible, all ? 'unselect' : 'remove', item.path) }, t(all ? 'removeFromCleanup' : 'addToCleanup'));
    }
    if (scope !== 'collection' && worktree && canStageWorktree(worktree)) {
      const checked = toolSelection.has(worktree.index);
      const disabled = !canChooseCleanup() || preparingTools || loadingTools;
      if (drawer) return h('button', { type: 'button', class: checked ? 'cleanup-choice' : 'primary', disabled,
        onclick: () => toggleWorktreeCleanup(worktree, !checked) }, t(checked ? 'removeFromCleanup' : 'addToCleanup'));
      return h('label', { class: 'cleanup-check' },
        h('input', { type: 'checkbox', 'data-worktree-path': item.path, checked, disabled, 'aria-label': t('deleteItem', { name: item.name }),
          onchange: event => toggleWorktreeCleanup(worktree, event.target.checked) }),
        h('span', { class: checkboxOnly ? 'visually-hidden' : null }, t('addToCleanup')));
    }
    if (checkboxOnly) return null;
    if (drawer && scope !== 'collection') {
      return unavailableCleanup();
    }
    return h('button', { ...attrs, type: 'button', class: 'cleanup-choice', onclick: () => {
      if ($('drawer').open) $('drawer').close();
      openTools({ tab: 'worktree', scopePath: item.path });
    } }, t(scope === 'collection' ? 'chooseWorktrees' : 'checkWorktree'));
  }
  if (!item.id) return null;
  if (canStageCandidate(item) || drawer && canReviseKeep(item)) {
    if (drawer) return h('button', { ...attrs, type: 'button', class: item.selected ? 'cleanup-choice' : 'primary',
      onclick: () => toggleCleanup(item, !item.selected) }, t(item.selected ? 'removeFromCleanup' : 'addToCleanup'));
    const label = t('addToCleanup');
    return h('label', { class: 'cleanup-check', title: checkboxOnly ? label : item.canStageTrash ? t('stageTrashHint') : null },
      h('input', { ...attrs, type: 'checkbox', checked: app.pendingCleanup.get(item.id) ?? item.selected, 'aria-label': t('deleteItem', { name: item.name }),
        onchange: (event) => toggleCleanup(item, event.target.checked) }),
      h('span', { class: checkboxOnly ? 'visually-hidden' : null }, label));
  }
  return drawer ? unavailableCleanup() : null;
}

const unavailableCleanup = () => h('button', { type: 'button', class: 'cleanup-choice', disabled: true }, t('addToCleanup'));

function tileClasses(entry, extra = '') {
  return `tile ${extra} cat-${CATEGORIES.includes(entry.category) ? entry.category : 'other'} ${entry.risk ? `risk-${entry.risk}` : ''} ${entry.complete === false ? 'incomplete' : ''}`;
}

function placeTile(map, rect, entry, extra, onclick) {
  // Slivers are unreadable and unclickable; the list below still shows them.
  if (rect.w < 8 || rect.h < 8) return null;
  const item = cleanupEntry(entry);
  const worktree = currentWorktree(item.path);
  const selected = item.selected || worktree && toolSelection.has(worktree.index);
  const risk = mapRisk(item, worktree);
  const label = [entry.name, fmt(entry.allocatedBytes), risk ? t(`risk_${risk}`) : '', selected ? t('selectedForCleanup') : ''].filter(Boolean).join(', ');
  const tiny = rect.w < 64 || rect.h < 40;
  const choice = onclick && rect.w >= 130 && rect.h >= 46 ? cleanupControl(entry, { checkboxOnly: true }) : null;
  const tile = h(onclick ? 'button' : 'div', {
    type: onclick ? 'button' : null,
    class: `${tileClasses(item, extra)}${tiny ? ' tiny' : ''}${choice ? ' has-map-choice' : ''}`,
    style: { left: `${rect.x}px`, top: `${rect.y}px`, width: `${Math.max(rect.w, 0)}px`, height: `${Math.max(rect.h, 0)}px` },
    'aria-label': label,
    'aria-pressed': onclick ? String(app.selectedId === entry.id) : null,
    title: entry.path ?? entry.name,
    'data-id': entry.id ?? null,
    'data-worktree-path': item.worktreeScope === 'checkout' || worktree ? item.path : null,
    'data-staged': selected ? 'true' : null,
    onclick,
  });
  if (extra.includes('parent')) tile.append(h('span', { class: 'head' }, h('span', { class: 'name' }, entry.name), h('span', { class: 'size' }, fmt(entry.allocatedBytes))));
  else tile.append(...[h('span', { class: 'name' }, entry.name), h('span', { class: 'size' }, fmt(entry.allocatedBytes)), risk && risk !== 'unassessed' ? h('span', { class: 'badge-wrap' }, riskBadge(risk)) : null].filter(Boolean));
  map.append(tile);
  if (choice) {
    // Keep the checkbox outside the tile button so the two actions are independently accessible.
    map.append(h('div', { class: 'map-choice', style: { left: `${rect.x + rect.w - 26}px`, top: `${rect.y + 3}px` } }, choice));
  }
  return tile;
}

function renderMap() {
  const map = $('map');
  map.replaceChildren();
  const tree = app.tree;
  if (!tree?.parent) {
    const label = app.state?.ended ? 'chatEnded' : browserReady() ? 'mapLoading' : BROWSER_LABEL[app.transport.status];
    map.append(h('div', { class: 'empty' }, t(label)));
    return;
  }
  $('mapped').textContent = t('mapped', { bytes: fmt(tree.parent.allocatedBytes) });
  const width = map.clientWidth;
  const height = map.clientHeight;
  const shown = tree.entries.filter((entry) => Number(entry.allocatedBytes) > 0).slice(0, MAP_TILES);
  const hidden = tree.entries.slice(MAP_TILES).reduce((sum, entry) => sum + Number(entry.allocatedBytes), 0) + Number(tree.other?.allocatedBytes ?? 0);
  const hiddenCount = Math.max(tree.entries.length - MAP_TILES, 0) + (tree.other?.count ?? 0);
  const items = shown.map((entry) => ({ type: 'node', entry, value: Number(entry.allocatedBytes) }));
  if (tree.parent.small && Number(tree.parent.small.allocatedBytes) > 0) items.push({ type: 'files', value: Number(tree.parent.small.allocatedBytes), entry: { name: t('smallFiles', { n: tree.parent.small.count }), allocatedBytes: tree.parent.small.allocatedBytes, category: 'other' } });
  if (hidden > 0) items.push({ type: 'other', value: hidden, entry: { name: t('other', { n: hiddenCount }), allocatedBytes: String(hidden), category: 'other' } });
  items.sort((a, b) => b.value - a.value);
  const rects = squarify(items.map((item) => item.value), { x: 0, y: 0, w: width, h: height });
  items.forEach((item, index) => {
    const rect = { x: rects[index].x + 2, y: rects[index].y + 2, w: rects[index].w - 4, h: rects[index].h - 4 };
    if (item.type !== 'node') return placeTile(map, rect, item.entry, item.type, null);
    const nested = item.entry.children?.length && rect.w > 120 && rect.h > 90;
    placeTile(map, rect, item.entry, nested ? 'parent' : '', () => selectNode(item.entry));
    if (!nested) return;
    // Children fill the inner area; the unlisted remainder keeps areas proportional.
    const children = item.entry.children.filter((child) => Number(child.allocatedBytes) > 0);
    const remainder = Math.max(item.value - children.reduce((sum, child) => sum + Number(child.allocatedBytes), 0), 0);
    const inner = { x: rect.x + 6, y: rect.y + 26, w: rect.w - 12, h: rect.h - 32 };
    const childRects = squarify([...children.map((child) => Number(child.allocatedBytes)), remainder].filter((value, position) => position < children.length || value > 0), inner);
    children.forEach((child, position) => {
      const cr = childRects[position];
      const entry = { ...child, path: child.path ?? `${item.entry.path}/${child.name}` };
      placeTile(map, { x: cr.x + 1, y: cr.y + 1, w: cr.w - 2, h: cr.h - 2 }, entry, 'child', () => selectNode(entry));
    });
  });
}

function renderCrumbs() {
  const tree = app.tree;
  if (!tree?.parent) return;
  const crumbs = [...tree.ancestors, { id: tree.parent.id, name: tree.parent.name }];
  $('crumbs').replaceChildren(...crumbs.flatMap((crumb, index) => [
    index ? h('span', { 'aria-hidden': 'true', class: 'sub' }, '›') : null,
    h('button', { type: 'button', 'aria-current': index === crumbs.length - 1 ? 'page' : null, title: crumb.name, onclick: () => loadTree(crumb.id) }, crumb.name),
  ]).filter(Boolean));
}

function listRow(entry, fullPath = false) {
  const label = fullPath ? entry.path : entry.name;
  const action = h('td', { 'data-worktree-control': entry.worktreeScope ? '' : null }, cleanupControl(entry));
  if (entry.worktreeScope) action.worktreeEntry = entry;
  return h('tr', {}, h('td', {}, entry.id ? h('button', { type: 'button', class: 'link', onclick: () => selectNode(entry) }, label) : label, entry.alias ? h('span', { class: 'sub' }, ' (hard link)') : null, entry.boundary ? h('span', { class: 'sub' }, ` (${entry.boundary})`) : null),
    h('td', { class: 'num' }, fmt(entry.allocatedBytes)),
    h('td', {}, riskBadge(mapRisk(entry, currentWorktree(entry.path))) ?? (entry.complete === false ? h('span', { class: 'sub' }, t('incomplete')) : '')),
    action);
}

function renderList(append = false) {
  const tree = app.tree;
  const rows = (tree?.entries ?? []).map(entry => listRow(entry));
  if (append) $('list').append(...rows);
  else $('list').replaceChildren(...rows);
  $('more').hidden = !tree?.nextCursor;
}

async function loadTree(parentId = app.parentId, { quiet = false } = {}) {
  const request = ++app.treeRequest;
  app.loadingTree = request;
  try {
    const query = new URLSearchParams();
    if (parentId) query.set('parentId', parentId);
    const tree = await api('GET', `/api/tree?${query}`, undefined, { signal: AbortSignal.timeout(STATE_TIMEOUT_MS) });
    if (request !== app.treeRequest) return;
    // Skip re-rendering identical data so focus and hover survive polling.
    const key = JSON.stringify(tree);
    app.treeAt = Date.now();
    if (key === app.treeJson) return;
    app.treeJson = key;
    app.tree = tree;
    app.parentId = tree.parent?.id ?? null;
  } catch (error) {
    if (request !== app.treeRequest) return;
    if (error.code === 'unknown-node' && parentId) return loadTree(null, { quiet });
    if (!quiet) banner(reason(error.message));
    return;
  } finally {
    if (app.loadingTree === request) app.loadingTree = null;
  }
  renderCrumbs();
  renderMap();
  if (!app.search) renderList();
}

async function search(text) {
  app.search = text.trim();
  if (!app.search) return renderList();
  const result = await api('GET', `/api/tree?q=${encodeURIComponent(app.search)}`).catch(() => null);
  if (result) $('list').replaceChildren(...result.entries.map(entry => listRow(entry, true)));
}

function selectNode(entry) {
  if (!entry.id) return;
  app.selectedId = entry.id;
  for (const tile of document.querySelectorAll('.tile[aria-pressed]')) tile.setAttribute('aria-pressed', String(tile.dataset.id === entry.id));
  keepChatPosition(renderChat);
  openDrawer(entry.id, entry);
}

// ------------------------------------------------------------------ dialogs

function evidenceItem(item) {
  if (item.kind === 'documentation' && /^https:\/\//.test(item.reference)) return h('li', {}, h('a', { href: item.reference, target: '_blank', rel: 'noopener noreferrer' }, item.reference));
  return h('li', {}, `${t(item.kind)}: ${item.reference}`);
}

/**
 * Keep the drawer's first action current as a stage request finishes or a
 * consultation changes the same candidate. Longer evidence stays in place.
 *
 * @example
 * renderDrawerCleanup();
 */
function renderDrawerCleanup() {
  if (!app.drawer) return;
  if (app.drawer.revision !== app.state.revision) {
    $('drawer').close();
    return;
  }
  const { entry, error } = app.drawer;
  const item = cleanupEntry(entry);
  const area = $('drawer-cleanup');
  if (!area) return;
  const worktree = currentWorktree(item.path);
  const gitScope = Boolean(item.worktreeScope || worktree);
  const collection = item.worktreeScope === 'collection' ? worktreeCollection(item.path) : null;
  const pending = app.pendingCleanup.has(item.id) || gitScope && (loadingTools || preparingTools);
  const worktreeSelected = Boolean(worktree && toolSelection.has(worktree.index));
  const key = JSON.stringify([item.risk, item.decision, item.selected, item.canStageTrash, item.cleanupReason, inventory?.id, worktree?.decision,
    worktreeSelected, collection?.selected, inventory?.worktreeReviewVersion, canChooseCleanup(), pending, error]);
  if (area.dataset.state === key) return;
  area.dataset.state = key;
  const restoreFocus = area.contains(document.activeElement);
  const control = cleanupControl(item, { drawer: true });
  let explanation = error;
  if (!explanation) {
    if (!browserReady()) explanation = t(BROWSER_LABEL[app.transport.status]);
    else if (app.state.paused || app.state.ended) explanation = t(app.state.ended ? 'ended' : 'paused');
    else if (collection && loadingTools) explanation = t('wtCheckingFolder');
    else if (pending) explanation = t('checkingCleanup');
    else if (collection) explanation = currentToolInventory()
      ? collection.members.length ? t('wtFolderCount', { selected: collection.selected, eligible: collection.eligible.length, excluded: collection.excluded.length }) : t('wtFolderEmpty')
      : canChooseCleanup() ? t('wtCheckingFolder') : t('cleanupUnavailable');
    else if (worktree?.decision === 'keep') explanation = t('wtReviewKeep');
    else if (worktree?.blocked && !canStageWorktree(worktree)) {
      explanation = [t(worktree.blocked), reason(worktree.blockDetail?.reason), worktree.blockDetail?.path].filter(Boolean).join(' · ');
    } else if (gitScope) explanation = worktree ? t('worktreePurpose') : t('wtScopeEmpty');
    else if (item.decision === 'keep') explanation = reason(item.cleanupReason) || t('chatVerdictKeep');
    else if (!canStageCandidate(item)) explanation = reason(item.cleanupReason ?? item.reason) || t('cleanupUnavailable');
    else if (item.canStageTrash || item.risk === 'review') explanation = t('stageTrashHint');
  }
  const keep = worktree?.review && worktree.decision !== 'keep'
    ? () => decideWorktree(worktree, 'keep')
    : !gitScope && item.risk === 'review' && item.decision !== 'keep' ? () => toggleCleanup(item, false, { keep: true }) : null;
  const paths = worktree?.review?.paths ?? worktree?.generated ?? [];
  const relative = row => row.path.slice(item.path.length + 1);
  const includedFiles = collection?.eligible.flatMap(row => (row.review?.paths ?? row.generated ?? []).map(file => relative(row) + '/' + file)) ?? [];
  area.replaceChildren(
    h('div', { class: 'drawer-cleanup-actions' }, control,
      app.state.paused && canReconnect() ? h('button', { type: 'button', onclick: reconnectSession }, t('resume')) : null,
      collection ? h('button', { type: 'button', onclick: () => {
        $('drawer').close();
        openTools({ tab: 'worktree', scopePath: item.path });
      } }, t('chooseWorktrees')) : null,
      keep ? h('button', { type: 'button', disabled: !canChooseCleanup() || pending, onclick: keep }, t('keep')) : null),
    h('p', { class: error ? 'cleanup-explanation error' : 'cleanup-explanation sub', role: 'status', text: explanation }),
    includedFiles.length ? h('details', { class: 'drawer-cleanup-paths' }, h('summary', {}, t('wtFolderPaths')),
      h('ul', { class: 'mono' }, ...includedFiles.map(file => h('li', {}, file)))) : null,
    collection?.excluded.length ? h('details', { class: 'drawer-cleanup-paths' }, h('summary', {}, t('wtFolderExcluded', { n: collection.excluded.length })),
      h('ul', {}, ...collection.excluded.map(row => h('li', {}, h('code', {}, relative(row)), ' — ',
        row.decision === 'keep' ? t('wtReviewKeep') : t(row.blocked), row.blockDetail?.reason ? ' · ' + reason(row.blockDetail.reason) : '')))) : null,
    ...(paths.length ? [h('div', { class: 'drawer-cleanup-paths' },
      h('b', {}, t('wtResidue', { n: paths.length })), h('ul', { class: 'mono' }, ...paths.map(relative => h('li', {}, relative))))] : []));
  if (restoreFocus) area.querySelector('input, button')?.focus({ preventScroll: true });
}

/**
 * Show the on-disk mode for the entry opened by {@link openDrawer}.
 * A slower response from another drawer cannot replace the current entry's permissions.
 *
 * @example
 * void showPermissions(app.drawer, permissionsCell);
 */
async function showPermissions(drawer, cell) {
  const { id: candidateId, revision, entry } = drawer;
  const query = new URLSearchParams({ scanId: app.state.scanId, revision, candidateId });
  try {
    const { permissions } = await api('GET', `/api/permissions?${query}`);
    if (app.drawer !== drawer) return;
    if (!permissions) {
      cell.textContent = t('permissionsUnavailable');
      return;
    }
    const { mode, symbolic, uid, gid, owner, group } = permissions;
    const rows = [
      [t('permissionOwner'), owner && owner !== '?' ? owner : `UID ${uid}`, 6],
      [t('permissionGroup'), group && group !== '?' ? group : `GID ${gid}`, 3],
      [t('permissionOthers'), '', 0],
    ];
    const access = rows.map(([who, account, shift]) => {
      const bits = (mode >> shift) & 7;
      const exec = (bits & 1) !== 0;
      const rights = [bits & 4 ? t('permissionRead') : '', bits & 2 ? t('permissionWrite') : '',
        exec ? t(entry.kind === 'dir' ? 'permissionTraverse' : 'permissionExecute') : ''].filter(Boolean);
      return h('li', {}, h('span', {}, [who, account].filter(Boolean).join(' ')), h('span', {}, rights.join(' · ') || t('permissionNone')));
    });
    cell.replaceChildren(h('code', {}, mode.toString(8).padStart(4, '0') + '  ' + symbolic), h('ul', {}, ...access));
  } catch (error) {
    if (app.drawer === drawer) cell.textContent = t(error.status === 404 && error.code === 'not-found' ? 'permissionsOld' : 'permissionsUnavailable');
  }
}

function openDrawer(id, node = null) {
  const candidate = candidateById(id);
  const entry = cleanupEntry(node ?? app.tree?.entries.find((item) => item.id === id) ?? { id, name: id });
  app.drawer = { id, entry, revision: app.state.revision, error: null };
  const permissionsCell = h('div', { class: 'file-permissions', 'aria-live': 'polite' }, t('permissionsLoading'));
  const rows = [
    [t('allocated'), fmt(entry.allocatedBytes)],
    [t('logical'), fmt(entry.logicalBytes ?? candidate?.logicalBytes)],
    [t('permissions'), permissionsCell],
    [t('coverage'), (candidate?.complete ?? entry.complete) === false ? t('incomplete') : t('complete')],
  ];
  if (candidate?.purpose) rows.push([t('purpose'), candidate.purpose]);
  if (candidate?.operation) rows.push([t('operation'), operationLabel(candidate)]);
  if (candidate?.consequences?.length) rows.push([t('consequences'), h('ul', {}, ...candidate.consequences.map((text) => h('li', {}, text)))]);
  if (candidate?.evidence?.length) rows.push([t('evidence'), h('ul', {}, ...candidate.evidence.map(evidenceItem))]);
  if (candidate?.question) rows.push([t('question'), candidate.question]);
  const dirLike = entry.kind === 'dir' || entry.hasChildren;
  $('drawer-body').replaceChildren(...[
    h('h2', { id: 'drawer-title' }, entry.name),
    h('p', { class: 'drawer-path' }, h('code', {}, entry.path ?? '')),
    h('div', { id: 'drawer-cleanup', class: 'drawer-cleanup' }),
    h('div', { class: 'row drawer-actions' },
      dirLike ? h('button', { type: 'button', onclick: () => { $('drawer').close(); loadTree(id); } }, t('openFolder')) : null,
      h('button', { type: 'button', disabled: !live(), onclick: () => changeContext('add', id) }, t('attachChat')),
      h('button', { type: 'button', onclick: () => $('drawer').close() }, t('close'))),
    h('dl', {}, ...rows.flatMap(([label, value]) => [h('dt', {}, label), h('dd', {}, value)])),
  ].filter(Boolean));
  renderDrawerCleanup();
  openDialog($('drawer'));
  void showPermissions(app.drawer, permissionsCell);
  if (entry.worktreeScope) refreshToolInventory();
}

$('drawer').addEventListener('close', () => {
  if (!$('drawer').open) app.drawer = null;
});

function openPlan(plan, { restore = false } = {}) {
  const dialog = $('plan-dialog');
  const seconds = () => Math.max(0, Math.round((Date.parse(plan.expiresAt) - Date.now()) / 1000));
  const intro = h('p', {}, t(restore ? 'restoreIntro' : 'planIntro', { s: seconds() }));
  const irreversible = plan.entries.filter((entry) => entry.irreversible).length;
  const confirmButton = h('button', {
    type: 'button',
    class: 'danger',
    onclick: async () => {
      if (!browserReady()) return banner(t(BROWSER_LABEL[app.transport.status]));
      if (!live()) return banner(t(app.state.paused ? 'paused' : 'ended'));
      confirmButton.disabled = true;
      try {
        await api('POST', `/api/plans/${plan.planId}/confirm`, { manifestHash: plan.manifestHash, nonce: plan.nonce });
        dialog.close();
        banner(t('started'));
      } catch (error) {
        banner(reason(error.message));
        dialog.close();
      }
      await refresh();
    },
  }, restore ? t('restore') : t('confirm'));
  dialog.replaceChildren(h('div', { class: 'dlg' },
    h('h2', { id: 'plan-title' }, restore ? t('restoreTitle') : t('planTitle')),
    intro,
    h('table', { class: 'manifest' },
      h('thead', {}, h('tr', {}, h('th', {}, t('path')), h('th', {}, t('operation')), h('th', {}, t('allocated')), h('th', {}, ''))),
      h('tbody', {}, ...plan.entries.map((entry) => h('tr', { 'data-plan-entry': entry.candidateId ?? entry.operationId },
        h('td', { class: 'mono' }, entry.action === 'restore' ? `${entry.trashPath} → ${entry.destinationPath}` : entry.path),
        h('td', {}, entry.action === 'restore' ? t('restoreOp') : entry.operation === 'cli' ? entry.command : t(entry.operation === 'trash' ? 'trash' : 'remove'),
          entry.generated?.length ? h('div', { class: 'sub' }, t(entry.reviewed ? 'wtReviewedPaths' : 'wtGenerated', { paths: entry.generated.join(', ') })) : null),
        h('td', {}, fmt(entry.allocatedBytes)),
        h('td', {}, entry.irreversible ? t('irreversible') : entry.action === 'restore' ? '' : t('restorable')))))),
    plan.conflicts?.length ? h('div', {}, h('b', {}, t('conflicts')), h('ul', {}, ...plan.conflicts.map((conflict) => h('li', {}, `${conflict.path}: ${reason(conflict.reason)}`)))) : null,
    irreversible ? h('p', { class: 'warn' }, t('irreversibleWarn', { n: irreversible })) : null,
    plan.entries.some((entry) => entry.operation === 'trash') ? h('p', { class: 'note' }, t('trashNote')) : null,
    h('div', { class: 'row' }, h('button', { type: 'button', autofocus: true, onclick: () => dialog.close() }, t('cancel')), confirmButton)));
  dialog.countdown = setInterval(() => {
    intro.textContent = t(restore ? 'restoreIntro' : 'planIntro', { s: seconds() });
    if (!seconds()) confirmButton.disabled = true;
  }, 1000);
  openDialog(dialog);
}

async function requestRestore(operationId, destinationMode) {
  try {
    openPlan(await api('POST', '/api/restores', { operationId, destinationMode }), { restore: true });
  } catch (error) {
    if (error.code !== 'destination-occupied') return banner(reason(error.message));
    const dialog = $('plan-dialog');
    dialog.replaceChildren(h('div', { class: 'dlg' }, h('h2', { id: 'plan-title' }, t('restoreTitle')), h('p', { class: 'warn' }, t('occupied')),
      h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => dialog.close() }, t('cancel')), h('button', { type: 'button', class: 'primary', onclick: () => { dialog.close(); requestRestore(operationId, 'sibling'); } }, t('restoreBeside')))));
    openDialog(dialog);
  }
}

// ------------------------------------------------------------------ actions

$('composer').addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = $('chat-input').value.trim();
  // Repeated Enter while a request is in flight must create only one message.
  if (!text || !live() || !browserReady() || app.sending) return;
  await sendChatText(text);
});

/** Send free text, binding it to the question currently shown in the composer when supported. */
async function sendChatText(text) {
  const worktreeIndexes = worktreeDraftIndexes();
  if (worktreeIndexes === null) {
    app.sendError = t('wtChatStale');
    keepChatPosition(renderChatProgress);
    return;
  }
  const questionId = 'outstandingQuestionId' in app.state ? activeChatQuestion()?.id : null;
  $('chat-input').value = '';
  await transmitChat('/api/chat', {
    candidateIds: (app.state.chatContext ?? []).map(item => item.id), text,
    ...(questionId ? { questionId } : {}),
    ...(worktreeIndexes.length ? { inventoryId: inventory.id, worktreeIndexes } : {}),
  }, text);
}

/** Submit the option bound to the currently outstanding question exactly once. */
async function chooseChatReply(questionId, optionIndex) {
  const question = activeChatQuestion();
  if (app.sending || !live() || !browserReady() || question?.id !== questionId || !question.replyOptions?.[optionIndex]) return;
  const text = question.replyOptions[optionIndex];
  if ('outstandingQuestionId' in app.state) {
    await transmitChat('/api/chat-choice', { questionId, optionIndex }, text);
  } else {
    await transmitChat('/api/chat', { candidateIds: [], text }, text);
  }
  if (document.activeElement === document.body || $('chat-options').contains(document.activeElement)) $('chat-input').focus();
}

/**
 * Show a submission before POSTing it and bind both sides to the same request ID.
 * {@link sendChatText} and {@link chooseChatReply} use the captured context for retries.
 *
 * @example
 * await transmitChat('/api/chat', { candidateIds: [], text }, text);
 */
async function transmitChat(route, payload, text) {
  const { scanId, revision } = app.state;
  const requestKey = JSON.stringify([route, scanId, revision, payload]);
  const failed = [...outgoingChat.values()].find(attempt => attempt.message.clientState === 'failed' && attempt.requestKey === requestKey);
  if (failed) return sendChatAttempt(failed);

  const requestId = crypto.randomUUID();
  const question = activeChatQuestion();
  const source = app.state.chat.find(message => message.id === question?.replyTo);
  const context = payload.candidateIds?.length ? app.state.chatContext : source?.context;
  const worktrees = payload.worktreeIndexes?.length ? worktreeDraft?.items : source?.worktrees;
  const attempt = {
    route, requestKey, payload: { scanId, revision, ...payload, requestId },
    message: { id: requestId, role: 'user', text, context, worktrees, revision, createdAt: new Date().toISOString(), status: 'pending' },
  };
  outgoingChat.set(requestId, attempt);
  await sendChatAttempt(attempt);
}

/** Re-submit the exact message if the first POST could not be confirmed. */
function retryChatSend(id) {
  const attempt = outgoingChat.get(id);
  if (!live() || !browserReady() || app.sending || attempt?.message.clientState !== 'failed' ||
      attempt.payload.revision !== app.state.revision || attempt.payload.scanId !== app.state.scanId) return;
  void sendChatAttempt(attempt);
}

/** Hand a pending request to the local runtime and keep its status visible until it is confirmed. */
async function sendChatAttempt(attempt) {
  app.sending = attempt.message.id;
  app.sendError = null;
  attempt.message.clientState = 'sending';
  outgoingChatVersion += 1;
  keepChatPosition(() => {
    renderMessages();
    renderChatProgress();
  }, { followLatest: true });
  try {
    await api('POST', attempt.route, attempt.payload, { signal: AbortSignal.timeout(STATE_TIMEOUT_MS) });
    attempt.message.clientState = 'accepted';
  } catch (error) {
    attempt.message.clientState = 'failed';
    attempt.error = error.name === 'TimeoutError' ? t('connBrowserTimeout') : error.message;
  } finally {
    app.sending = null;
    outgoingChatVersion += 1;
    keepChatPosition(() => {
      renderMessages();
      renderChatProgress();
    });
    await refresh();
  }
}
$('chat-input').addEventListener('keydown', (event) => {
  // Japanese IME uses Enter to confirm a conversion. Shift+Enter inserts a newline.
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  $('composer').requestSubmit();
});
$('context-clear').addEventListener('click', () => {
  worktreeDraft = null;
  if (app.state.chatContext?.length) changeContext('clear');
  else keepChatPosition(renderChat);
});
$('show-recs').addEventListener('click', () => $('recs-title').scrollIntoView({ block: 'start' }));
$('select-safe').addEventListener('click', () => {
  // Only currently eligible, non-overlapping safe items (shallowest first).
  const chosen = [];
  const taken = app.state.candidates.filter((candidate) => candidate.selected);
  const overlaps = (a, b) => a.path === b.path || a.path.startsWith(`${b.path}/`) || b.path.startsWith(`${a.path}/`);
  for (const candidate of app.state.candidates.filter((item) => item.risk === 'safe' && !item.selected).sort((a, b) => a.path.length - b.path.length)) {
    if (![...taken, ...chosen].some((other) => overlaps(candidate, other))) chosen.push(candidate);
  }
  if (chosen.length) setSelected(chosen.map((candidate) => candidate.id), true);
});
/**
 * Build one manifest from the explicit map, worktree and Docker selections.
 * Both entry points keep the user's basket when they cancel or a check fails.
 *
 * @example
 * await reviewSelection();
 */
async function reviewSelection() {
  if (preparingTools || app.pendingCleanup.size || (toolSelection.size && (loadingTools || !currentToolInventory()))) return;
  const fromTools = $('tool-dialog').open;
  const candidateIds = app.state.candidates.filter(candidate => candidate.selected).map(candidate => candidate.id);
  const indexes = selectedToolItems().map(item => item.index);
  if (!candidateIds.length && !indexes.length) return;
  const { scanId, revision } = app.state;
  const body = { scanId, revision, candidateIds };
  preparingTools = true;
  renderFooter();
  toolActions();
  try {
    if (indexes.length) Object.assign(body, { inventoryId: inventory.id, indexes });
    const plan = await api('POST', indexes.length ? '/api/tool-plans' : '/api/plans', body);
    if (fromTools) $('tool-dialog').close();
    openPlan(plan);
  } catch (error) {
    const detail = (error.data?.conflicts ?? []).map(item => item.path + ' ' + reason(item.reason)).join(' · ');
    const message = [reason(error.message), detail].filter(Boolean).join(' · ');
    if (fromTools) {
      $('tool-error').textContent = message;
      $('tool-error').hidden = false;
    } else banner(message);
    if (indexes.length && error.data?.code === 'plan-stale') void refresh().then(() => loadTools({ retainError: true }));
  } finally {
    preparingTools = false;
    renderFooter();
    toolActions();
  }
  await refresh();
}
$('cleanup').addEventListener('click', reviewSelection);
$('rescan').addEventListener('click', async () => {
  await api('POST', '/api/rescan', { scanId: app.state.scanId }).catch((error) => banner(reason(error.message)));
  await refresh();
});

/** Keep the saved report downloadable after the server finishes the session. */
async function requestReport(route) {
  if (app.savingReport) return null;
  app.savingReport = true;
  try {
    let result;
    try {
      result = await api('POST', route, { download: true });
    } catch (error) {
      // Older services reject the field before export or end takes effect.
      if (error.status !== 400 || error.code !== 'unknown-field') throw error;
      result = await api('POST', route, {});
    }
    const { download } = result;
    if (typeof download?.html === 'string' && typeof download.filename === 'string') {
      const link = $('report-download');
      if (link.href) URL.revokeObjectURL(link.href);
      link.href = URL.createObjectURL(new Blob([download.html], { type: 'text/html;charset=utf-8' }));
      link.download = download.filename;
      link.hidden = false;
    }
    return result;
  } finally {
    app.savingReport = false;
  }
}

$('export').addEventListener('click', async () => {
  try {
    const report = await requestReport('/api/export');
    if (!report) return;
    banner(report.download ? t('reportReady') : t('exported', { path: report.snapshot }));
  } catch (error) {
    banner(reason(error.message));
  }
});
/**
 * Save reports and end after the user clicks either finish button.
 * Sharing this handler keeps the header and post-cleanup flow consistent.
 * @example
 * await endSession();
 */
async function endSession() {
  try {
    const result = await requestReport('/api/end');
    if (!result) return;
    banner(t('endedBanner', { path: result.reports?.snapshot ?? '' }));
  } catch (error) {
    banner(reason(error.message));
  }
  await refresh();
}
$('end').addEventListener('click', endSession);
$('finish').addEventListener('click', endSession);
$('continue').addEventListener('click', () => {
  $('search').focus();
  banner(null);
});
$('restore-trash').addEventListener('click', () => {
  const choices = $('outcomes').querySelectorAll('button:not(:disabled)');
  // A single item can open its manifest directly; multiple items remain explicit choices.
  if (choices.length === 1) choices[0].click();
  else choices[0]?.focus();
});
/** Retry both links from this view without replaying an existing chat or cleanup action. */
async function reconnectSession() {
  if (app.reconnecting || !canReconnect()) return;
  app.reconnecting = true;
  app.reconnectNote = '';
  keepChatPosition(renderAgent);
  try {
    if (!app.viewer) {
      if (await redeemViewerLink()) void poll();
      return;
    }
    if (!browserReady()) await refresh();
    if (!browserReady() || !canReconnect()) return;
    try {
      await api('POST', '/api/reconnect', {}, { signal: AbortSignal.timeout(STATE_TIMEOUT_MS) });
    } catch (error) {
      if (error.status !== 404 || app.state.agent.connection) throw error;
      // An older local service can resume its scan but has no authenticated Codex route.
      if (app.state.paused) await api('POST', '/api/resume', {}, { signal: AbortSignal.timeout(STATE_TIMEOUT_MS) });
      app.reconnectNote = t('connLegacyHelp');
    }
  } catch (error) {
    app.reconnectNote = error.name === 'TimeoutError' ? t('connBrowserTimeout') : reason(error.message);
    if (error.code === 'session-ended' && app.state) {
      app.state.ended = true;
      app.state.paused = false;
      renderStatus();
    }
  } finally {
    if (app.viewer) await refresh();
    app.reconnecting = false;
    keepChatPosition(renderAgent);
  }
}
for (const id of ['resume', 'chat-resume', 'conn-retry', 'tool-reconnect']) $(id).addEventListener('click', reconnectSession);
let lastActivitySent = 0;
// Only real user gestures extend inactivity; periodic UI refresh does not.
for (const eventName of ['pointerdown', 'keydown']) document.addEventListener(eventName, (event) => {
  if (!event.isTrusted || !live() || !browserReady() || Date.now() - lastActivitySent < 15_000) return;
  lastActivitySent = Date.now();
  api('POST', '/api/activity', {}).catch(() => {});
}, { passive: true });
let searchTimer;
$('search').addEventListener('input', (event) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => search(event.target.value), 250);
});
$('more').addEventListener('click', async () => {
  const query = new URLSearchParams({ cursor: String(app.tree.nextCursor) });
  if (app.parentId) query.set('parentId', app.parentId);
  const page = await api('GET', `/api/tree?${query}`).catch((error) => banner(reason(error.message)));
  if (!page) return;
  app.tree = { ...app.tree, nextCursor: page.nextCursor };
  $('list').append(...page.entries.map(entry => listRow(entry)));
  $('more').hidden = !page.nextCursor;
});
new ResizeObserver(() => renderMap()).observe($('map'));

// ------------------------------------------------------------------ polling

function updateMapAfterPoll() {
  const { revision, phase, candidates } = app.state;
  const risks = candidates.map(item => `${item.id}:${item.risk}:${item.decision}:${item.selected}`).join(',');
  const treeKey = `${revision}:${phase}:${risks}`;
  const changed = treeKey !== app.treeKey;
  if (app.loadingMap || app.loadingTree || (!changed && Date.now() - app.treeAt < (phase === 'scanning' ? 2000 : 4000))) return;
  app.treeKey = treeKey;
  app.loadingMap = loadTree(app.parentId, { quiet: true }).then(async () => {
    if (changed && app.search) await search(app.search);
  }).finally(() => { app.loadingMap = null; });
}

/**
 * Read current localhost state after a viewer action or during {@link poll}.
 * An older request can carry a newer snapshot if the server held it for a change.
 *
 * @param waitMs - Bounded server wait used by the background poll. Viewer actions fetch immediately.
 * @example
 * await refresh();
 */
async function refresh({ waitMs = 0 } = {}) {
  if (app.state?.ended || app.transport.status === 'expired') return false;
  const request = ++app.stateRequest;
  let state;
  try {
    const query = new URLSearchParams({ after: String(app.seq) });
    if (waitMs) query.set('waitMs', String(waitMs));
    state = await api('GET', `/api/state?${query}`, undefined, { signal: AbortSignal.timeout(STATE_TIMEOUT_MS) });
    if (!Number.isInteger(state.seq) || !state.agent) throw new Error('Unexpected state response.');
  } catch (error) {
    if (app.state?.ended || app.transport.status === 'expired') return false;
    if (request < app.lastStateRequest) return true;
    app.lastStateRequest = request;
    app.transport.status = error.status === 401 ? 'expired' : error.name === 'TimeoutError' ? 'timeout' : 'lost';
    keepChatPosition(renderAgent);
    renderDrawerCleanup();
    syncCleanupControls();
    return app.transport.status !== 'expired';
  }
  if (app.state?.ended || app.transport.status === 'expired') return false;
  const latestRequest = request >= app.lastStateRequest;
  if (state.seq < app.seq || (!latestRequest && state.seq === app.seq)) return true;
  // Transport observations follow request order even when a held request has a newer snapshot.
  if (latestRequest) {
    app.lastStateRequest = request;
    app.transport = { status: 'ready', lastConfirmedAt: Date.now() };
  }
  if (!state.unchanged || 'stateWait' in state) app.stateWait = state.stateWait === true;
  if (['working', 'listening'].includes(state.agent.connection?.consumer)) app.reconnectNote = '';
  if (state.unchanged) {
    app.state.agent = state.agent;
    keepChatPosition(renderAgent);
    renderDrawerCleanup();
    syncCleanupControls();
  } else {
    app.state = state;
    app.seq = state.seq;
    if (state.locale && state.locale !== locale) {
      locale = state.locale;
      applyStaticText();
    }
    render();
    refreshToolInventory();
  }
  if (state.ended) {
    clearTimeout(app.timer);
    return false;
  }
  updateMapAfterPoll();
  return true;
}

/**
 * Keep one state request pending for live updates on servers that support waiting.
 * Short responses share a minimum poll interval. An unchanged response keeps the usual idle cadence.
 *
 * @example
 * void poll();
 */
async function poll() {
  if (app.state?.ended) return;
  const wait = app.stateWait && browserReady();
  const previousSeq = app.seq;
  const startedAt = performance.now();
  const keepGoing = await refresh({ waitMs: wait ? STATE_WAIT_MS : 0 });
  if (!keepGoing || app.state?.ended) return;

  if (app.stateWait && browserReady()) {
    const period = wait && app.seq === previousSeq ? STATE_WAIT_MS : STATE_COALESCE_MS;
    app.timer = setTimeout(poll, Math.max(0, period - (performance.now() - startedAt)));
    return;
  }
  const active = ['sending', 'queued', 'pending', 'working'].includes($('chat-progress').dataset.state);
  app.timer = setTimeout(poll, active ? CHAT_POLL_MS : 1000);
}

/** Keep an unused viewer link in memory so a transient localhost error can be retried. */
async function redeemViewerLink() {
  try {
    const data = await api('POST', '/api/session', { token: app.bootstrapToken }, { signal: AbortSignal.timeout(STATE_TIMEOUT_MS) });
    app.bootstrapToken = null;
    app.viewer = data.viewerToken;
    locale = data.locale ?? locale;
    sessionStorage.setItem('disk-map-viewer', app.viewer);
    applyStaticText();
    return true;
  } catch (error) {
    app.transport.status = error.status === 401 ? 'expired' : error.name === 'TimeoutError' ? 'timeout' : 'lost';
    return false;
  }
}

async function bootstrap() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  // Remove the one-use token from the address bar and history immediately.
  history.replaceState(null, '', location.pathname);
  app.viewer = sessionStorage.getItem('disk-map-viewer');
  locale = sessionStorage.getItem('disk-map-locale') === 'ja' ? 'ja' : 'en';
  if (!app.viewer) app.bootstrapToken = fragment.get('t');
  applyStaticText();
  app.redeemingViewer = Boolean(app.bootstrapToken);
  renderAgent();
  if (app.redeemingViewer) await redeemViewerLink();
  app.redeemingViewer = false;
  if (!app.viewer) {
    if (app.transport.status === 'checking') app.transport.status = 'missing';
    renderAgent();
    return;
  }
  poll();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !canReconnect() || Date.now() - app.transport.lastConfirmedAt < STATE_TIMEOUT_MS) return;
  if (browserReady()) {
    app.transport.status = 'checking';
    keepChatPosition(renderAgent);
  }
  void refresh();
});

// A draft can retain exact attachments while the user and agent discuss them.
let worktreeDraft = null;
let inventory = null;
let toolTab = 'worktree';
let toolScope = null;
let loadingTools = false;
let preparingTools = false;
let pendingWorktree = null;
const toolSelection = new Set();
const visibleToolRows = new Map();
const dockerTypes = ['containers', 'networks', 'images', 'buildCache'];

const reviewedForRemoval = item => item.type === 'worktree' && item.blocked === 'wtIgnored' && item.review && item.decision === 'remove';
const selectableTool = item => item.decision !== 'keep' && (!item.blocked || reviewedForRemoval(item));
const toolKey = item => item.type === 'worktree'
  ? JSON.stringify([item.path, item.detail, item.blocked, item.blockDetail, item.review?.key, item.generated, item.residue, item.selectionKey])
  : JSON.stringify([item.type, item.objectId, item.name]);

function sameToolScan(left, right) {
  return Boolean(left && right && left.scanId === right.scanId && left.revision === right.revision);
}

function currentToolInventory() {
  return app.state?.phase === 'complete' && sameToolScan(inventory, app.state)
    && inventory.worktreeReviewVersion >= (app.state.worktreeReviewVersion ?? 0);
}

// Every map and chat checkbox uses the same current Git inventory as the tools panel.
function currentWorktree(target) {
  return currentToolInventory() ? inventory.items.find(item => item.type === 'worktree' && item.path === target) : null;
}

/**
 * Resolve a collection to registered descendant checkouts for the detail drawer.
 * The final plan consumes the same inventory indexes as the individual picker.
 *
 * @example
 * worktreeCollection('/Users/me/.codex/worktrees');
 */
function worktreeCollection(folder) {
  const members = currentToolInventory() ? inventory.items.filter(item => item.type === 'worktree' && item.path.startsWith(folder + '/')) : [];
  const eligible = members.filter(canStageWorktree);
  return { members, eligible, excluded: members.filter(item => !canStageWorktree(item)),
    selected: eligible.filter(item => toolSelection.has(item.index)).length };
}

/**
 * Select an exact worktree from its current inventory row.
 * A row with known ignored paths uses the server's existing worktree decision.
 *
 * @example
 * toggleWorktreeCleanup(worktree, true);
 */
function toggleWorktreeCleanup(item, selected) {
  // A refreshed inventory may have different ignored paths or a newer Keep choice.
  if (currentWorktree(item.path) !== item || !canChooseCleanup() || !canStageWorktree(item) || preparingTools || loadingTools) {
    renderFooter();
    return;
  }
  void setWorktreeSelection([item], selected ? 'remove' : 'unselect', item.path);
}

/**
 * Return the eligible rows selected in either tab for the viewer footer and exact manifest.
 * No selection is returned if the scan or worktree decisions changed.
 *
 * @example
 * const indexes = selectedToolItems().map(item => item.index);
 */
function selectedToolItems() {
  return currentToolInventory() ? inventory.items.filter(item => toolSelection.has(item.index) && selectableTool(item)) : [];
}

/**
 * Resolve staged targets against the latest inventory before sending the chat message.
 * Stable metadata survives a refresh. Changed targets require a new attachment.
 */
function worktreeDraftIndexes() {
  if (!worktreeDraft?.items.length) return [];
  if (!currentToolInventory() || !sameToolScan(worktreeDraft, inventory)) return null;
  const current = new Map(inventory.items.filter(item => item.type === 'worktree').map(item => [toolKey(item), item.index]));
  const indexes = worktreeDraft.items.map(item => current.get(toolKey(item)));
  return indexes.includes(undefined) ? null : indexes;
}

/**
 * Share exact worktree metadata through the existing composer after the user submits.
 * Leave any text they had already entered available for editing.
 */
function stageWorktreeChat(items) {
  if (!items.length || !currentToolInventory() || !live()) return;
  worktreeDraft = { scanId: inventory.scanId, revision: inventory.revision, items };
  const input = $('chat-input');
  if (!input.value.trim()) input.value = t('wtDiscussPrompt');
  const dialog = $('tool-dialog');
  dialog.returnTo = null;
  dialog.close();
  keepChatPosition(renderChat);
  input.focus();
}

/** Keep actions tied to the current inventory, including selections on the other tab. */
function toolActions() {
  const busy = loadingTools || preparingTools;
  const canChoose = !busy && browserReady() && live() && currentToolInventory();
  const count = selectedToolItems().length + (app.state?.summary.selected.count ?? 0);
  $('tool-rows').inert = !canChoose;
  $('review-tools').disabled = !canChoose || !count;
  $('review-tools').textContent = t('toolReview', { n: count });
  $('tool-reconnect').hidden = !canReconnect() || (browserReady() && !app.state?.paused);
  $('reload-tools').disabled = busy || !browserReady() || !live() || app.state?.phase !== 'complete';
}

function decideWorktree(item, decision) {
  if (item.review) void setWorktreeSelection([item], decision, item.path);
}

/**
 * Stage or unstage exact inventory rows from a checkout or collection drawer.
 * Git rechecks outstanding ignored-file decisions before any rows are selected.
 *
 * @example
 * await setWorktreeSelection(rows, 'remove', folder);
 */
async function setWorktreeSelection(items, decision, folder) {
  if (!items.length || !canChooseCleanup() || loadingTools || preparingTools || !currentToolInventory()) return;
  const displayed = inventory;
  if (items.some(row => displayed.items[row.index] !== row)) return;
  const fromTools = $('tool-dialog').open;
  const { scanId, revision, id: inventoryId } = displayed;
  const reviews = decision === 'unselect' ? [] : items.filter(row => row.review && row.decision !== decision);
  let reload = false;
  preparingTools = true;
  pendingWorktree = { paths: new Set(items.map(row => row.path)), selected: decision === 'remove' };
  if (app.drawer?.entry.path === folder) app.drawer.error = null;
  $('tool-error').hidden = true;
  toolActions();
  renderFooter();
  renderDrawerCleanup();
  try {
    // Each review request uses the server's 500-decision limit and the version from the previous response.
    for (let start = 0; start < reviews.length; start += 500) {
      const batch = reviews.slice(start, start + 500);
      const result = await api('POST', '/api/worktree-review', {
        scanId, revision, inventoryId, worktreeReviewVersion: displayed.worktreeReviewVersion,
        decisions: batch.map(row => ({ key: row.review.key, decision })),
      });
      if (inventory !== displayed || !sameToolScan(displayed, app.state) ||
          result.worktreeReviewVersion < (app.state.worktreeReviewVersion ?? 0)) {
        reload = true;
        return;
      }
      displayed.worktreeReviewVersion = result.worktreeReviewVersion;
      for (const row of batch) row.decision = decision;
    }
    for (const row of items) {
      if (decision === 'remove') toolSelection.add(row.index);
      else toolSelection.delete(row.index);
    }
  } catch (error) {
    const message = error.status === 409 ? t('wtRefreshReview') : reason(error.message);
    if (app.drawer?.entry.path === folder) app.drawer.error = message;
    else if (!fromTools) banner(message);
    if (fromTools) {
      $('tool-error').textContent = message;
      $('tool-error').hidden = false;
    }
    reload = error.status === 409;
  } finally {
    preparingTools = false;
    pendingWorktree = null;
    renderTools();
    if (items.length === 1 && $('tool-dialog').open && toolTab === 'worktree') {
      const row = $('tool-rows').querySelector(`[data-tool-index="${items[0].index}"]`);
      row?.querySelector(decision === 'remove' && !reload ? 'input' : 'summary')?.focus();
    }
    renderFooter();
    renderDrawerCleanup();
    keepChatPosition(renderMessages);
    if (reload) void loadTools({ retainError: true });
    else refreshToolInventory();
  }
}

/**
 * Display the eligibility reason and residual Git path metadata for one row.
 * The attachment button remains available for hard blocks so they can be discussed.
 */
function toolRow(item, onSelection) {
  const isGit = item.type === 'worktree';
  const exactPath = item.path ?? item.name;
  const label = isGit ? exactPath : item.name;
  const detail = [item.detail, item.bytes ? fmt(item.bytes) : '', item.path ? shortPath(item.path) : item.name !== item.objectId ? item.objectId : ''].filter(Boolean).join(' · ');
  const keep = item.decision === 'keep';
  const reviewed = reviewedForRemoval(item);
  const status = keep ? 'wtReviewKeep' : reviewed ? 'wtReviewRemove' : item.review ? 'wtReviewPending' : null;
  const residue = item.residue ?? [];
  return h('div', { 'data-tool-index': item.index },
    h('div', { class: 'tool-item' },
      h('label', {},
        h('input', {
          type: 'checkbox', checked: toolSelection.has(item.index), disabled: !selectableTool(item) || preparingTools,
          'aria-label': `${t('include')}: ${label}`,
          onchange: event => {
            if (event.target.checked) toolSelection.add(item.index);
            else toolSelection.delete(item.index);
            onSelection();
          },
        }),
        h('span', {}, item.name, h('span', { class: 'sub mono', title: exactPath }, detail),
          status ? h('span', { class: reviewed ? 'sub tool-reviewed' : 'sub' }, t(status)) : null,
          item.blocked && !reviewed && item.blocked !== 'wtKept' ? h('span', { class: 'sub tool-reason' }, t(item.blocked)) : null,
          item.blockDetail ? h('span', { class: 'sub' }, reason(item.blockDetail.reason),
            item.blockDetail.path ? [' ', h('code', {}, item.blockDetail.path)] : null) : null,
          item.blocked && !item.review ? h('span', { class: 'sub' }, t(item.blocked + 'Next')) : null,
          item.generated?.length ? h('span', { class: 'sub' }, t('wtGenerated', { paths: item.generated.join(', ') })) : null)),
      isGit && item.blocked ? h('button', { type: 'button', class: 'link', disabled: preparingTools, 'aria-label': t('wtDiscussRow', { path: exactPath }), onclick: () => stageWorktreeChat([item]) }, t('wtDiscuss')) : null),
    residue.length || item.residueTruncated ? h('details', { class: 'tool-residue' },
      h('summary', { class: 'sub' }, t('wtResidue', { n: residue.length })),
      h('ul', { class: 'mono' }, ...residue.map(entry => h('li', {}, entry))),
      item.residueTruncated ? h('p', { class: 'sub' }, t('wtResiduePartial')) : null,
      item.review ? h('div', {},
        h('p', { class: 'sub' }, t('wtInlineHelp')),
        h('div', { class: 'wt-actions' },
          !keep ? h('button', { type: 'button', onclick: () => decideWorktree(item, 'keep') }, t('wtReviewKeep')) : null,
          !reviewed ? h('button', { type: 'button', onclick: () => decideWorktree(item, 'remove') }, t('addToCleanup')) : null)) : null) : null);
}

/** Render a page of each group and restrict bulk toggles to the displayed scope. */
function renderTools() {
  toolActions();
  $('wt-tab').setAttribute('aria-pressed', String(toolTab === 'worktree'));
  $('docker-tab').setAttribute('aria-pressed', String(toolTab === 'docker'));
  const isGit = toolTab === 'worktree';
  const scope = isGit ? toolScope : null;
  $('wt-scope').hidden = !scope;
  $('wt-scope-label').textContent = scope ? t('wtScope', { path: shortPath(scope) }) : '';
  if (!inventory) return;
  const list = $('tool-rows');
  const openedPaths = new Set([...list.querySelectorAll('details[open]')].map(details => details.parentElement.dataset.path));
  const scroll = list.scrollTop;
  list.replaceChildren();
  $('tool-help').textContent = isGit ? t('wtHelp') : inventory.context ? t('dockerHelp', { name: inventory.context }) : t('dockerOffline');
  const contains = (parent, child) => parent === child || child.startsWith(parent.endsWith('/') ? parent : parent + '/');
  const items = inventory.items.filter(item => isGit === (item.type === 'worktree') &&
    (!scope || contains(scope, item.path) || contains(item.path, scope)));
  const groups = isGit ? [...new Set(items.map(item => item.group))] : inventory.context ? dockerTypes : [];
  if (isGit && !groups.length) list.append(h('p', { class: 'sub' }, t(scope ? 'wtScopeEmpty' : 'noWorktrees')));
  for (const group of groups) {
    const members = items.filter(item => item.group === group);
    const eligible = members.filter(selectableTool);
    const limit = visibleToolRows.get(group) ?? 15;
    const title = isGit && group !== 'otherWorktrees' ? group : t(group);
    const allSelected = () => eligible.length > 0 && eligible.every(item => toolSelection.has(item.index));
    const label = () => t(allSelected() ? 'toolUnselect' : 'toolSelect');
    const section = h('section', { class: 'tool-group' });
    const toggle = h('button', { type: 'button', class: 'link', disabled: !eligible.length || preparingTools, onclick: () => {
      const remove = allSelected();
      for (const item of eligible) remove ? toolSelection.delete(item.index) : toolSelection.add(item.index);
      renderTools();
      renderFooter();
    } }, label());
    const changed = () => {
      toggle.textContent = label();
      toolActions();
      renderFooter();
    };
    section.append(h('div', { class: 'tool-group-head' }, h('h3', {}, title, h('small', {}, t('toolCount', { n: eligible.length, total: members.length }))), toggle));
    if (!members.length) section.append(h('p', { class: 'sub' }, t(inventory.unavailable.includes(group) ? 'toolUnavailable' : 'emptyGroup')));
    for (const item of members.slice(0, limit)) {
      const row = toolRow(item, changed);
      if (isGit) {
        row.dataset.path = item.path;
        const details = row.querySelector('details');
        if (details && openedPaths.has(item.path)) details.open = true;
      }
      section.append(row);
    }
    if (members.length > limit) section.append(h('button', { type: 'button', onclick: () => { visibleToolRows.set(group, limit + 50); renderTools(); } }, t('more')));
    list.append(section);
  }
  list.scrollTop = scroll;
}

/** Rebind a draft selection after refresh only to rows whose identity and eligibility still match. */
function retainToolSelection(previous, next) {
  const sameScan = sameToolScan(previous, next);
  const selected = new Set(sameScan ? previous.items
    .filter(item => toolSelection.has(item.index) && (item.type === 'worktree' || (previous.context === next.context && previous.engineKey === next.engineKey)))
    .map(toolKey) : []);
  toolSelection.clear();
  for (const item of next.items) {
    if (selected.has(toolKey(item)) && selectableTool(item)) toolSelection.add(item.index);
  }
}

/** Load the current scan's inventory on demand or when the agent changes a review decision. */
async function loadTools({ retainError = false } = {}) {
  if (loadingTools || preparingTools || app.state.phase !== 'complete' || !live()) return;
  const { scanId, revision, worktreeReviewVersion } = app.state;
  const dialogList = $('tool-rows');
  const previous = inventory;
  const checkoutDrawer = app.drawer?.entry.worktreeScope ? app.drawer : null;
  if (checkoutDrawer && !retainError) checkoutDrawer.error = null;
  loadingTools = true;
  if (!retainError) $('tool-error').hidden = true;
  dialogList.setAttribute('aria-busy', 'true');
  $('tool-help').textContent = t('toolLoading');
  toolActions();
  renderFooter();
  renderDrawerCleanup();
  try {
    const next = await api('POST', '/api/tool-storage', { scanId, revision });
    retainToolSelection(previous, next);
    if (!sameToolScan(previous, next)) visibleToolRows.clear();
    inventory = next;
  } catch (error) {
    const message = error.status === 404 ? t('toolOld') : reason(error.message);
    if (checkoutDrawer && app.drawer === checkoutDrawer) app.drawer.error = message;
    if (!inventory) $('tool-help').textContent = message;
    else {
      $('tool-error').textContent = message;
      $('tool-error').hidden = false;
    }
  } finally {
    loadingTools = false;
    dialogList.setAttribute('aria-busy', 'false');
    renderTools();
    if (inventory !== previous) {
      renderMap();
      // Update worktree actions on every loaded list page without discarding the rows.
      for (const cell of $('list').querySelectorAll('[data-worktree-control]')) {
        const control = cleanupControl(cell.worktreeEntry);
        cell.replaceChildren(...(control ? [control] : []));
      }
    }
    renderFooter();
    renderDrawerCleanup();
    keepChatPosition(renderMessages);
    if (!sameToolScan({ scanId, revision }, app.state) || worktreeReviewVersion !== app.state.worktreeReviewVersion) refreshToolInventory();
  }
}

function refreshToolInventory() {
  if (($('tool-dialog').open || app.drawer?.entry.worktreeScope || worktreeDraft?.items.length || toolSelection.size) && !currentToolInventory()) void loadTools();
}

/**
 * Open the storage list from the global header or a selected map folder.
 * The scope filters rows and group actions while keeping the shared selection.
 *
 * @example
 * openTools({ tab: 'worktree', scopePath: '/Users/me/.codex/worktrees' });
 */
function openTools({ tab = 'worktree', scopePath = null } = {}) {
  toolTab = tab;
  toolScope = scopePath;
  $('tool-error').hidden = true;
  openDialog($('tool-dialog'));
  if (currentToolInventory()) renderTools();
  else void loadTools();
}

$('developer-storage').addEventListener('click', () => openTools());
$('close-tools').addEventListener('click', () => $('tool-dialog').close());
$('reload-tools').addEventListener('click', () => loadTools());
$('wt-tab').addEventListener('click', () => { toolTab = 'worktree'; renderTools(); });
$('docker-tab').addEventListener('click', () => { toolTab = 'docker'; renderTools(); });
$('wt-clear-scope').addEventListener('click', () => { toolScope = null; renderTools(); });
$('review-tools').addEventListener('click', reviewSelection);

bootstrap();
