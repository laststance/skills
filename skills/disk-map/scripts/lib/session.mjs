// Authoritative server-side state for one disk-map run: scan revisions,
// candidates, selections, chat, plans, execution and reports.
import fsp from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { inspectToolStorage, inspectWorktrees, worktreeTool, toolEntry, executeToolEntry, dockerSelectionCurrent } from './tool-storage.mjs';
import { reviewTargetKind } from './review-targets.mjs';
import { HttpError, LEASE_MS, Mailbox, validateAssessment } from './bridge.mjs';
import { BrowserConnection } from './browser-connection.mjs';
import { checkConfirmation, executeEntry, recheckTarget, restoreEntry, sealPlan } from './cleanup.mjs';
import { categoryFor, effectiveRisk, eligibleAction, findOverlap, mapTrashReason, protectionReason, reconcileSelection } from './policy.mjs';
import { GOOGLE_UPDATER_CACHES, appCacheLeaf, checkRecipe, commandText, detectRecipe, operationOf, recipeDocs, resolveCli, listProcesses } from './recipes.mjs';
import { countByStatus, spaceMetrics as metricsImpl, writeReports } from './report.mjs';
import { translate } from '../../assets/i18n.mjs';
import { detectResidue } from './residue.mjs';
import { FLAG, createScan, subtreeDigest, volumeInfo } from './scanner.mjs';
import { formatBytes } from '../../assets/treemap.mjs';
import { canonicalJson, identityMismatch, identityOf, newId, runFixed, sha256, sumBytes, writePrivateJson } from './util.mjs';

const MAP_PREVIEW = 40;
const PAGE = 300;
const MICRO_BYTES = 1024 * 1024;
const MAX_CHAT_PROGRESS_CHARS = 32_000;
const MAX_CHAT_PROGRESS_UPDATES = 32;
const sendingChatReplies = new WeakSet();

/** Candidates too small to list individually: unassessed and under 1 MB. */
const isMicroCandidate = (candidate) => candidate.risk === 'unassessed' && BigInt(candidate.allocatedBytes) < BigInt(MICRO_BYTES);

/** Bucket items by a grouping key into a Map, preserving insertion order. */
function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

/**
 * Compare mixed-plan paths by directory identity after resolving aliases.
 * The planner uses this for firmlinks and equivalent paths with different spellings.
 *
 * @example
 * const overlapping = await overlapsWorktrees(mapCandidates, worktreeItems);
 */
async function overlapsWorktrees(candidates, worktrees) {
  const identities = new Map();
  const identityOfPath = dir => {
    if (!identities.has(dir)) identities.set(dir, fsp.stat(dir, { bigint: true }).then(stat => `${stat.dev}:${stat.ino}`, () => null));
    return identities.get(dir);
  };
  const groupIdentities = items => Promise.all(items.map(async item => {
    const target = await fsp.realpath(item.path).catch(() => null);
    const ancestors = new Set();
    for (let dir = target; dir;) {
      const identity = await identityOfPath(dir);
      if (identity) ancestors.add(identity);
      const parent = path.dirname(dir);
      dir = parent === dir ? null : parent;
    }
    return { identity: target && await identityOfPath(target), ancestors };
  }));
  const [mapPaths, worktreePaths] = await Promise.all([groupIdentities(candidates), groupIdentities(worktrees)]);
  return mapPaths.some(map => worktreePaths.some(worktree =>
    map.ancestors.has(worktree.identity) || worktree.ancestors.has(map.identity)));
}

/**
 * One live disk-map session. The HTTP bridge maps routes onto its methods.
 *
 * Created by `disk-map.mjs serve`; tests construct it directly with a
 * disposable root, home and Trash.
 *
 * @example
 * const session = new Session({ runDir, root: '/tmp/fixture', home: '/tmp/fixture', trashDir: '/tmp/trash' });
 * await session.startScan();
 */
export class Session {
  #stateWaiters = new Set();

  constructor(config) {
    this.config = { locale: 'en', idleTimeoutMs: 180_000, fileNodeThreshold: 1024 * 1024, aliases: new Map(), uid: process.getuid(), ...config };
    this.scanId = newId();
    this.revision = 0;
    this.seq = 0;
    this.epoch = 0;
    this.phase = 'starting';
    this.progress = null;
    this.scan = null;
    this.volume = null;
    this.cli = null;
    this.candidates = new Map();
    this.chat = [];
    this.chatContext = [];
    this.chatSubmissions = new Map();
    this.toolInventory = null;
    this.agentWorktreeInventory = null;
    this.worktreeDecisions = new Map();
    this.keptWorktrees = new Map();
    this.worktreeReviewVersion = 0;
    this.plans = new Map();
    this.outcomes = [...(config.priorOutcomes ?? [])];
    this.metrics = null;
    this.reports = null;
    this.ended = false;
    this.stopping = false;
    this.running = null;
    this.paused = false;
    this.lastViewerActivity = Date.now();
    this.pauseReport = null;
    this.lastCompletion = null;
    this.agent = { leaseUntil: 0, lastSeenAt: null, everConnected: false, connected: false };
    this.journalFile = path.join(config.runDir, 'journal.jsonl');
    this.mailbox = new Mailbox({ file: path.join(config.runDir, 'mailbox.jsonl'), onChange: () => this.bump(), spillDir: path.join(config.runDir, 'events') });
    this.attachBrowserRelay(config.browserRelay);
    this.policyCtx = { home: this.config.home, stateDir: this.config.stateDir, skillDir: this.config.skillDir, trashDir: this.config.trashDir, uid: this.config.uid, cli: null,
      preservedPaths: () => [...this.candidates.values()].filter((candidate) => candidate.assessment?.risk === 'protected' || (candidate.decision?.choice === 'keep' && candidate.decision.revision === this.revision)).map((candidate) => {
        const keep = candidate.decision?.choice === 'keep' && candidate.decision.revision === this.revision;
        return { path: candidate.path, keep, scope: keep ? 'subtree' : candidate.assessment.protectionScope ?? 'subtree' };
      }),
    };
    const exec = this.config.exec ?? runFixed;
    this.recipeCtx = { home: this.config.home, uid: this.config.uid, exec, cli: null };
    this.cachedRecipeCtx = { ...this.recipeCtx, exec: cachedExec(exec) };
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref?.();
  }

  log(line) {
    process.stderr.write(`[disk-map ${new Date().toISOString()}] ${line}\n`);
  }

  bump() {
    this.seq += 1;
    // A single state change is visible to every open viewer.
    for (const finish of this.#stateWaiters) finish();
  }

  /**
   * Let a scheduled viewer read wait for a new snapshot without recording user or agent activity.
   * The bridge passes the tab's disconnect signal and reads the snapshot after this settles.
   *
   * @param after - Sequence that the viewer already displayed.
   * @param timeoutMs - Maximum wait accepted by the bridge.
   * @param signal - Aborted when this viewer disconnects.
   * @example
   * await session.waitForStateChange(after, 900, signal);
   */
  async waitForStateChange(after, timeoutMs, signal) {
    // A stale viewer can catch up immediately, including while the runtime is closing.
    if (after !== this.seq || !timeoutMs || this.ended || this.stopping || signal.aborted) return;
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        this.#stateWaiters.delete(finish);
        // The mailbox acknowledgment and its final chat reply settle in the same event-loop turn.
        setImmediate(resolve);
      };
      const timer = setTimeout(finish, timeoutMs);
      this.#stateWaiters.add(finish);
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  // ---------------------------------------------------------------- agent lease

  /**
   * Bind a host relay to the current mailbox after serving starts or the runtime is recovered.
   * A read-only check makes relay availability visible before the browser asks it to wake the host.
   *
   * @example
   * session.attachBrowserRelay(relay);
   */
  attachBrowserRelay(relay) {
    this.browserConnection?.close();
    this.pauseWaiters ??= new Set();
    this.browserConnection = new BrowserConnection({
      ...this.config.browserConnectionTiming,
      relay, mailbox: this.mailbox, onChange: () => this.bump(), enabled: () => !this.stopping && (!this.paused || this.ended),
    });
    void this.browserConnection.check();
  }

  touchAgent() {
    const now = Date.now();
    this.agent.leaseUntil = now + LEASE_MS;
    this.agent.lastSeenAt = new Date(now).toISOString();
    this.agent.everConnected = true;
    if (!this.agent.connected && !this.paused) {
      this.agent.connected = true;
      this.bump();
    }
  }

  tick() {
    const now = Date.now();
    const connected = !this.paused && now < this.agent.leaseUntil;
    this.mailbox.expire();
    const messages = this.mailbox.counts();
    // Polling does not count as user activity; unresolved work keeps the agent attached.
    if (!this.paused && !this.ended && !this.stopping && !this.running && this.phase === 'complete'
      && messages.pending === 0 && messages.leased === 0 && now - this.lastViewerActivity >= this.config.idleTimeoutMs
      && !(this.outstandingQuestion() && (this.browserConnection.relayVerified || this.mailbox.activity().listening ||
        (connected && this.browserConnection.lastConsumer !== null && now - this.browserConnection.lastConsumer < LEASE_MS)))) {
      this.paused = true;
      this.agent.connected = false;
      this.agent.leaseUntil = 0;
      this.invalidatePlans();
      this.pauseReport = this.exportSnapshot().catch(() => null);
      this.mailbox.wake();
      this.bump();
      return;
    }
    if (connected !== this.agent.connected) {
      this.agent.connected = connected;
      this.bump();
    }
    this.browserConnection.tick();
  }

  agentStatus() {
    return { connected: this.agent.connected, everConnected: this.agent.everConnected, lastSeenAt: this.agent.lastSeenAt, leaseExpiresAt: this.agent.leaseUntil ? new Date(this.agent.leaseUntil).toISOString() : null, mailbox: this.mailbox.counts(), connection: this.browserConnection.status() };
  }

  async nextEvent(timeoutMs, signal, { waitResume = false } = {}) {
    let event = null;
    const deadline = Date.now() + timeoutMs;
    while (!signal?.aborted && !this.stopping) {
      const remaining = Math.max(0, deadline - Date.now());
      if (this.paused && !this.ended) {
        if (!waitResume) break;
        if (!remaining || !await this.waitForResume(remaining, signal)) return { type: 'idle', paused: true };
        continue;
      }
      // Resuming a paused waiter immediately restores its lease to review cleanup plans.
      this.touchAgent();
      const pending = this.mailbox.next(remaining, signal);
      this.browserConnection.noteConsumer();
      event = await pending;
      if (signal?.aborted) return { type: 'idle' };
      if (event) this.browserConnection.noteConsumer();
      this.touchAgent();
      if (event || !waitResume || !this.paused) break;
    }
    if (event) {
      if (this.onChatClaim && ['chat', 'investigate'].includes(event.kind)) {
        const { messageId, delivery, payload: { revision } } = event;
        Promise.resolve().then(() => this.onChatClaim({ messageId, revision, delivery })).catch(() => {});
      }
      return { type: 'event', ...event };
    }
    if (this.paused && !this.ended) {
      await this.pauseReport;
      return { type: 'session-paused', reports: this.reports, message: 'No user activity. Stop polling; the viewer remains read-only. On user request, run resume, then next.' };
    }
    return this.ended ? { type: 'session-ended', message: 'The user ended this session in the viewer. Run `stop`.' } : { type: 'idle' };
  }

  /** Wait for viewer lifecycle activity without taking a mailbox lease while paused. */
  waitForResume(timeoutMs, signal) {
    return new Promise(resolve => {
      const finish = resumed => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.pauseWaiters.delete(resume);
        resolve(resumed);
      };
      const resume = () => finish(true);
      const abort = () => finish(false);
      const timer = setTimeout(abort, timeoutMs);
      this.pauseWaiters.add(resume);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  heartbeat({ passive = false } = {}) {
    if (!passive && this.mailbox.renew()) this.browserConnection.noteConsumer();
    return { ok: true, ended: this.ended, paused: this.paused, ...this.agentStatus() };
  }

  agentSummary() {
    return { scanId: this.scanId, revision: this.revision, phase: this.phase, ended: this.ended, paused: this.paused, outstandingQuestionId: this.outstandingQuestion()?.id ?? null, chatContext: this.chatContext, completion: this.lastCompletion, reports: this.reports, progress: this.progress, agent: this.agentStatus(), summary: this.summary() };
  }

  /**
   * Extend activity after viewer input or completed work, never browser polling.
   * Called by the bridge and operation lifecycle so idle sessions can pause.
   * @example
   * session.touchViewer();
   */
  touchViewer() {
    this.lastViewerActivity = Date.now();
    return { ok: true, paused: this.paused };
  }

  /**
   * Resume after a user request from the viewer or invoking agent.
   * This only resumes investigation; expired cleanup consent is never restored.
   * @example
   * session.resume(); // { resumed: true }
   */
  resume() {
    if (this.ended || this.stopping) throw new HttpError(409, 'session-ended', 'This session has ended.');
    this.paused = false;
    this.touchViewer();
    this.invalidatePlans();
    this.bump();
    for (const resume of this.pauseWaiters) resume();
    return { resumed: true, message: 'Ask the invoking agent to continue its disk-map loop.' };
  }

  /**
   * Reconnect the viewer to the original host and retain any existing queued message IDs.
   * The browser calls this after inactivity or to retry a failed relay dispatch.
   *
   * @example
   * const { connection } = session.reconnect();
   */
  reconnect() {
    if (this.ended || this.stopping) throw new HttpError(409, 'session-ended', 'This session has ended.');
    const resumed = this.paused;
    if (resumed) this.resume();
    else this.touchViewer();
    this.browserConnection.request({ verify: true });
    return { ok: true, resumed, connection: this.browserConnection.status() };
  }

  // ---------------------------------------------------------------- scanning

  /**
   * Run (or re-run) the read-only scan as a new revision, carry unchanged
   * candidates forward, then post a `scan-complete` event for the agent.
   */
  async startScan({ notifyHost = false } = {}) {
    const previous = this.scan ? [...this.candidates.values()] : [];
    if (this.scan) this.revision += 1;
    this.chatContext = [];
    this.resetToolReview();
    this.epoch += 1;
    this.candidates = new Map();
    this.phase = 'scanning';
    this.progress = null;
    this.volume = await volumeInfo(this.config.root).catch(() => null);
    const recordsFile = path.join(this.config.runDir, `scan-r${this.revision}.jsonl`);
    let buffer = [];
    const flush = async () => {
      if (!buffer.length) return;
      const lines = buffer.map((record) => JSON.stringify(record)).join('\n');
      buffer = [];
      await fsp.appendFile(recordsFile, `${lines}\n`, { mode: 0o600 });
    };
    const flusher = setInterval(() => flush().catch(() => {}), 500);
    this.scan = createScan({
      root: this.config.root,
      aliases: this.config.aliases,
      fileNodeThreshold: this.config.fileNodeThreshold,
      onProgress: (progress) => {
        this.progress = progress;
        this.bump();
      },
      onDirectory: (record) => buffer.push(record),
    });
    this.bump();
    const result = await this.scan.run().finally(() => clearInterval(flusher));
    await flush();
    this.volume = await volumeInfo(this.config.root).catch(() => this.volume);
    this.cli ??= await resolveCli({ home: this.config.home, exec: this.recipeCtx.exec }).catch(() => ({}));
    this.policyCtx.cli = this.cli;
    this.recipeCtx.cli = this.cli;
    this.cachedRecipeCtx.cli = this.cli;
    this.phase = result.cancelled ? 'cancelled' : 'complete';
    this.touchViewer();
    const changed = await this.discoverCandidates(previous);
    this.bump();
    if (!this.stopping && !this.ended) {
      await this.mailbox.post('scan-complete', this.scanBrief(changed));
      if (notifyHost) this.browserConnection.request();
    }
    return result;
  }

  /**
   * Start the CLI or viewer's scan and publish a failure so the viewer can offer another attempt.
   * {@link Session#startScan} sets the revision before beginning asynchronous disk reads.
   *
   * @example
   * session.startBackgroundScan({ notifyHost: true });
   */
  startBackgroundScan({ notifyHost = false } = {}) {
    this.startScan({ notifyHost }).catch(error => {
      this.phase = 'failed';
      this.bump();
      this.log(`scan failed: ${error.stack}`);
    });
    return { started: true, revision: this.revision };
  }

  async rescan({ scanId }) {
    this.assertLive();
    if (scanId !== this.scanId) throw new HttpError(409, 'stale-scan', 'Unknown scan.');
    if (this.phase === 'scanning' || this.running) throw new HttpError(409, 'busy', 'A scan or cleanup is running.');
    return this.startBackgroundScan({ notifyHost: true });
  }

  /** Create candidates for recipe matches and carry unchanged earlier ones. */
  async discoverCandidates(previous) {
    const tree = this.scan.tree;
    const home = this.config.home;
    const exact = new Set([...GOOGLE_UPDATER_CACHES.map((rel) => path.join(home, rel))]);
    const changed = [];
    // Carry earlier candidates whose identity is unchanged; others need reassessment.
    for (const old of previous) {
      const index = tree.findByPath(old.path);
      if (index === undefined) continue;
      const node = tree.nodes[index];
      const same = !identityMismatch(old.identity, nodeIdentity(node)) && String(node.alloc) === old.allocatedBytes;
      tree.assignId(index, old.id);
      const candidate = this.ensureCandidate(index);
      if (same && old.assessment) {
        candidate.assessment = old.assessment;
        // Individual review eligibility must be verified again on each scan revision.
        candidate.readiness = candidate.reviewKind ? null : old.readiness;
        candidate.purpose = old.purpose;
        candidate.consequences = old.consequences;
        candidate.question = old.question;
        candidate.evidence = old.evidence;
        candidate.userUnchecked = old.userUnchecked;
        candidate.selected = old.selected && old.risk === 'safe';
        this.evaluate(candidate);
      } else if (old.assessment) {
        changed.push(candidate.id);
      }
    }
    for (let index = 1; index < tree.nodes.length; index += 1) {
      const node = tree.nodes[index];
      if (node.kind !== 'dir' || node.boundary) continue;
      const parent = tree.nodes[node.parent];
      const parentName = parent.name;
      // Offer top-level repository outputs without enumerating every dependency's dist folder.
      const projectOutput = (parent.flags & FLAG.REPO_ROOT) && ['target', 'dist', 'build'].includes(node.name);
      const quick = node.name === '.next' || node.name === '.turbo' || parentName === 'DerivedData' || parentName === 'Caches' || parentName === '.lume'
        || node.name === '_cacache' || /Cache|^v\d+$|^uv$/.test(node.name) || node.name.startsWith('com.');
      if (!quick && !projectOutput) continue;
      const target = tree.pathOf(index);
      if (projectOutput || parentName === '.lume' || detectRecipe(target, node, { home, cli: this.cli }) || exact.has(target)) this.ensureCandidate(index);
    }
    // Residue of uninstalled apps becomes review candidates; the note tells
    // the agent why it surfaced (e.g. no installed app matches the name).
    for (const hit of await detectResidue({ home, tree, exec: this.recipeCtx.exec, appDirs: this.config.appDirs })) {
      const index = tree.findByPath(hit.path);
      if (index === undefined) continue;
      const candidate = this.ensureCandidate(index);
      if (candidate.residue) continue;
      candidate.residue = hit;
      this.evaluate(candidate);
    }
    return changed;
  }

  /**
   * Collect large home regions for agent investigation without flooding events.
   * {@link Session.candidatePage} caches this size order once per scan revision.
   * @example
   * const regions = session.largestRegions();
   */
  largestRegions() {
    const tree = this.scan.tree;
    const home = this.config.home;
    const floor = Math.min(50 * 1024 * 1024, tree.nodes[0].alloc / 100);
    const largest = [];
    for (let index = 0; index < tree.nodes.length; index += 1) {
      const node = tree.nodes[index];
      if (node.removed || node.kind === 'symlink' || node.alloc < floor) continue;
      const target = tree.pathOf(index);
      if (!target.startsWith(`${home}/`) || target.split('/').length - home.split('/').length > 4) continue;
      largest.push({ candidateId: tree.idOf(index), path: target, allocatedBytes: String(node.alloc), category: categoryFor(target, home) });
    }
    return largest.sort((a, b) => Number(BigInt(b.allocatedBytes) - BigInt(a.allocatedBytes)) || a.path.localeCompare(b.path));
  }

  /**
   * Return a bounded, size-ordered page for the agent CLI. Revision binding
   * prevents missing or repeating candidates after cleanup or a rescan.
   * @example
   * session.candidatePage({ revision: 0, kind: 'candidates', cursor: 0, limit: 8 });
   */
  candidatePage({ revision, kind = 'candidates', cursor = 0, limit = 20 }) {
    this.assertRevision(this.scanId, revision);
    if (this.phase === 'scanning' || !this.scan?.tree) throw new HttpError(409, 'scan-running', 'Wait for the scan to finish.');
    if (!['candidates', 'largest'].includes(kind) || !Number.isSafeInteger(cursor) || cursor < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new HttpError(400, 'invalid-field', 'Use kind candidates|largest, a nonnegative cursor and limit 1–20.');
    if (this.largestRevision !== this.revision) {
      this.largestCache = this.largestRegions();
      this.candidatePageIds = [...this.candidates.values()]
        .sort((a, b) => Number(BigInt(b.allocatedBytes) - BigInt(a.allocatedBytes)) || a.path.localeCompare(b.path))
        .map((candidate) => candidate.id);
      this.largestRevision = this.revision;
    }
    // Inspecting a new region must not shift already-issued page cursors.
    const rows = kind === 'largest' ? this.largestCache : this.candidatePageIds.map((id) => this.candidateContext(this.candidates.get(id)));
    const items = [];
    let bytes = 0;
    // Bound serialized detail as well as item count for long paths/reasons.
    for (const item of rows.slice(cursor, cursor + limit)) {
      const size = Buffer.byteLength(JSON.stringify(item));
      if (items.length && bytes + size > 20_000) break;
      items.push(item);
      bytes += size;
    }
    return { scanId: this.scanId, revision, kind, total: rows.length, items, nextCursor: cursor + items.length < rows.length ? cursor + items.length : null };
  }

  /**
   * Build the compact event after scanning; the CLI requests further pages on demand.
   * @example
   * const eventPayload = session.scanBrief(changedCandidateIds);
   */
  scanBrief(changed) {
    const candidates = this.candidatePage({ revision: this.revision, limit: 8 });
    const largest = this.candidatePage({ revision: this.revision, kind: 'largest', limit: 8 });
    const { boundaries, ...coverage } = this.coverage();
    return {
      scanId: this.scanId, revision: this.revision, root: this.displayRoot(), phase: this.phase,
      volume: this.volume, coverage, candidates: candidates.items, largest: largest.items,
      candidateCount: candidates.total, largestCount: largest.total,
      candidatesNextCursor: candidates.nextCursor, largestNextCursor: largest.nextCursor,
      changedCandidateCount: changed.length,
      instructions: 'Use candidates --revision N --kind candidates|largest --cursor N for more pages. Use probe --candidate-id UUID for sanitized local evidence. Assess exact leaves; container-only protection must use protectionScope: container.',
    };
  }

  /**
   * Gather local evidence for one scanned UUID without exposing process argv.
   * Called by the probe CLI; it never writes an assessment or selects cleanup.
   * @example
   * await session.probeCandidate({ candidateId, revision: 0 });
   */
  async probeCandidate({ candidateId, revision }) {
    this.assertRevision(this.scanId, revision);
    const index = this.scan.tree.indexOf(candidateId);
    if (index === undefined) throw new HttpError(404, 'unknown-candidate', 'No such candidate in this revision.');
    const candidate = this.ensureCandidate(index);
    const usage = await listProcesses(this.recipeCtx);
    const recipe = candidate.reviewKind ? 'trash' : candidate.recipe;
    const readiness = recipe ? await checkRecipe(recipe, candidate, this.recipeCtx) : null;
    const checkedAt = new Date().toISOString();
    // Surface exact child directories when a broad parent is being investigated.
    const tree = this.scan.tree;
    const insideState = this.config.stateDir && (candidate.path === this.config.stateDir || candidate.path.startsWith(this.config.stateDir + path.sep));
    const browseChildren = !insideState && (candidate.protection?.startsWith('Too broad') || candidate.protection?.startsWith('Contains protected data') ||
      candidate.protection?.startsWith('A whole application') || candidate.path === path.join(this.config.home, '.lume') ||
      [this.config.home, path.join(this.config.home, 'Library'), path.join(this.config.home, 'Library/Application Support')].includes(candidate.path));
    const children = browseChildren ? tree.nodes[index].children.filter(child => tree.nodes[child].kind === 'dir' && !tree.nodes[child].removed)
      .sort((a, b) => tree.nodes[b].alloc - tree.nodes[a].alloc).slice(0, 8)
      .map(child => ({ candidateId: tree.idOf(child), path: tree.pathOf(child), allocatedBytes: String(tree.nodes[child].alloc) })) : [];
    return { ...this.candidateContext(candidate), checkedAt, usage, readiness, children,
      evidence: [{ kind: 'local', reference: `Metadata-only probe; complete=${candidate.complete}; recipe=${recipe ?? 'none'}; readiness=${readiness?.ok ?? 'unknown'}; ${readiness?.reason ?? 'No raw process arguments or file contents returned.'}`, checkedAt }],
      documentation: candidate.reviewKind === 'lume-vm' ? ['https://cua.ai/docs/lume/guides/manage-vms'] : recipeDocs(recipe, candidate.path, this.config.home),
    };
  }

  // ---------------------------------------------------------------- candidates

  /**
   * Read exact scan metadata for map entries and cleanup candidates.
   * Displaying the map does not register each of its nodes for agent review.
   *
   * @example
   * const target = session.scannedTarget(0);
   */
  scannedTarget(index) {
    const tree = this.scan.tree;
    const node = tree.nodes[index];
    const target = tree.pathOf(index);
    const repoIndex = tree.repoRootOf(index);
    return {
      id: tree.idOf(index),
      scanId: this.scanId,
      revision: this.revision,
      path: target,
      name: node.name,
      kind: node.kind,
      nodeIndex: index,
      allocatedBytes: String(node.alloc),
      logicalBytes: String(node.logical),
      identity: nodeIdentity(node),
      complete: node.kind === 'dir' ? node.complete : node.boundary === null,
      boundary: node.boundary,
      nlink: node.nlink,
      flags: node.flags,
      protectedDesc: node.protectedDesc ?? null,
      repoRoot: repoIndex >= 0 ? tree.pathOf(repoIndex) : tree.enclosingRepoRoot,
      recipe: detectRecipe(target, node, { home: this.config.home, cli: this.cli }),
      category: categoryFor(target, this.config.home),
    };
  }

  /** Create (once) the candidate record for a tree node; the ID is the node UUID. */
  ensureCandidate(index) {
    const id = this.scan.tree.idOf(index);
    const existing = this.candidates.get(id);
    if (existing) return existing;
    const target = this.scannedTarget(index);
    const candidate = {
      ...target,
      reclaimableBytes: null,
      subtreeDigest: null,
      assessment: null,
      residue: null,
      readiness: null,
      decision: null,
      selected: false,
      userUnchecked: false,
      risk: 'unassessed',
      reason: '',
      purpose: appCacheLeaf(target.path, this.config.home) ? `${appCacheLeaf(target.path, this.config.home).app} cache` : '',
      consequences: [],
      evidence: [],
      question: null,
    };
    candidate.reviewKind = reviewTargetKind(candidate, this.config.home);
    candidate.reviewVerified = false;
    this.candidates.set(id, candidate);
    this.evaluate(candidate);
    return candidate;
  }

  /** Recompute risk + selection; invalidates pending plans on any change. */
  evaluate(candidate) {
    const previousRisk = candidate.risk;
    candidate.protection = protectionReason(candidate, this.policyCtx);
    const result = effectiveRisk(candidate, this.policyCtx);
    const risk = result.risk;
    const reason = candidate.reviewKind && candidate.readiness?.ok === false && !candidate.reviewVerified && risk === 'protected'
      ? candidate.readiness.reason : result.reason;
    candidate.risk = risk;
    candidate.reason = reason;
    const selectionChanged = reconcileSelection(candidate);
    if (selectionChanged || previousRisk !== risk) this.invalidatePlans();
  }

  invalidatePlans() {
    this.epoch += 1;
  }

  candidateContext(candidate) {
    return {
      candidateId: candidate.id, path: candidate.path, kind: candidate.kind, allocatedBytes: candidate.allocatedBytes, logicalBytes: candidate.logicalBytes,
      complete: candidate.complete, risk: candidate.risk, reason: candidate.reason, recipe: candidate.assessment?.recipe ?? candidate.recipe,
      reviewTarget: candidate.reviewKind, detectedRecipe: candidate.recipe, protected: Boolean(candidate.protection), repoRoot: candidate.repoRoot, revision: candidate.revision,
      residue: candidate.residue?.note ?? null,
      purpose: candidate.purpose, question: candidate.question,
    };
  }

  /** Apply current assessments and check readiness before allowing safe selection. */
  async assess(body) {
    this.assertLive();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid-body', 'Body must be a JSON object.');
    const allowed = new Set(['scanId', 'revision', 'messageId', 'assessments']);
    for (const key of Object.keys(body)) if (!allowed.has(key)) throw new HttpError(400, 'unknown-field', `Unknown field "${key.slice(0, 40)}".`);
    if (body.scanId !== this.scanId || body.revision !== this.revision) throw new HttpError(409, 'stale-revision', `Current scan revision is ${this.revision}.`, { revision: this.revision });
    if (!Array.isArray(body.assessments) || body.assessments.length === 0 || body.assessments.length > 500) throw new HttpError(400, 'invalid-field', 'assessments must be a non-empty array (max 500).');
    if (this.phase === 'scanning') throw new HttpError(409, 'scan-running', 'Wait for the scan to finish.');
    const items = body.assessments.map(validateAssessment);
    const before = new Map([...this.candidates.values()].map((candidate) => [candidate.id, { risk: candidate.risk, selected: candidate.selected }]));
    // Every new assessment voids manifests before any asynchronous readiness check.
    this.invalidatePlans();
    const results = [];
    for (const item of items) {
      const index = this.scan.tree.indexOf(item.candidateId);
      if (index === undefined) {
        results.push({ candidateId: item.candidateId, status: 'unknown-candidate' });
        continue;
      }
      const candidate = this.ensureCandidate(index);
      const previous = candidate.assessment;
      // Reassessment revokes permission to Trash, never the user's choice to Keep.
      if (candidate.decision?.mapTrashDigest) {
        // A map check grants reversible Trash consent only.
        candidate.decision = null;
        candidate.selected = false;
      } else if (previous && candidate.decision?.choice !== 'keep' && ['risk', 'purpose', 'reason', 'question', 'recipe', 'consequences', 'evidence', 'protectionScope'].some((key) => canonicalJson(previous[key]) !== canonicalJson(item[key]))) {
        candidate.decision = null;
      }
      candidate.assessment = { ...item, assessedAt: new Date().toISOString(), revision: this.revision };
      candidate.purpose = item.purpose;
      candidate.consequences = item.consequences;
      candidate.question = item.question;
      candidate.evidence = item.evidence;
      const recipe = item.recipe ?? (item.risk === 'review' ? 'trash' : null);
      const operation = recipe ? operationOf(recipe) : null;
      candidate.reclaimableBytes = item.reclaimableBytes ?? (operation === 'remove' ? candidate.allocatedBytes : operation === 'trash' ? '0' : null);
      if (candidate.reviewKind) {
        // Check the exact scope before making an individually questioned item reviewable.
        candidate.readiness = await checkRecipe('trash', candidate, this.recipeCtx);
        candidate.reviewVerified = candidate.readiness.ok && item.risk === 'review' && item.recipe === 'trash' &&
          Boolean(item.question?.trim()) && item.consequences.length > 0 && item.evidence.some(e => e.kind === 'local');
      } else {
        candidate.readiness = item.risk === 'safe' && item.recipe && item.recipe !== 'trash' ? await checkRecipe(item.recipe, candidate, this.cachedRecipeCtx) : null;
      }
      this.evaluate(candidate);
      results.push({ candidateId: candidate.id, status: 'applied', risk: candidate.risk, reason: candidate.reason, selected: candidate.selected });
    }
    // A child assessment can change the eligibility of an already selected parent.
    for (const candidate of this.candidates.values()) this.evaluate(candidate);
    for (const result of results) {
      if (result.status !== 'applied') continue;
      const candidate = this.candidates.get(result.candidateId);
      Object.assign(result, { risk: candidate.risk, reason: candidate.reason, selected: candidate.selected });
    }
    if (body.messageId) await this.mailbox.answer(body.messageId);
    this.bump();
    const affected = [...this.candidates.values()].filter((candidate) => {
      const previous = before.get(candidate.id);
      return previous && (previous.risk !== candidate.risk || previous.selected !== candidate.selected);
    }).map((candidate) => ({ candidateId: candidate.id, path: candidate.path, previous: before.get(candidate.id), risk: candidate.risk, selected: candidate.selected, reason: candidate.reason }));
    return { revision: this.revision, results, affected };
  }

  /**
   * Publish a public progress update for a viewer or host message the agent is handling.
   *
   * The same reply holds every update. A stream replaces its previous text at a higher
   * sequence. An update ID makes an explicit, discrete commentary update idempotent.
   *
   * @throws When the message was never delivered, the delivery changed, or the scan is stale.
   * @example
   * session.publishChatProgress({ messageId, revision, text: 'Checking this folder’s metadata.' });
   */
  publishChatProgress({ messageId, revision, text, updateId, streamId, sequence, delivery }) {
    this.assertLive();
    const streamed = streamId !== undefined;
    if (streamed !== (sequence !== undefined) || (streamed && (sequence < 1 || updateId !== undefined)) ||
        (text === undefined && (streamed || updateId !== undefined))) {
      throw new HttpError(400, 'invalid-field', 'Use text with a stream ID and positive sequence, or with an optional update ID.');
    }

    const asked = this.chat.find(entry => entry.id === messageId && entry.role === 'user');
    if (!asked) throw new HttpError(404, 'unknown-message', 'No such chat message.');
    if (revision !== this.revision || asked.revision !== revision) {
      throw new HttpError(409, 'stale-revision', 'The scan changed. Reload the current state.');
    }
    const event = this.mailbox.get(messageId);
    if (asked.origin !== 'host' && !event?.deliveries) {
      throw new HttpError(409, 'not-delivered', 'Message was not delivered to the agent yet.');
    }
    if (delivery !== undefined && event?.deliveries !== delivery) {
      throw new HttpError(409, 'delivery-changed', 'A newer delivery is handling this message.');
    }

    const existing = this.chat.find(entry => entry.role === 'agent' && entry.replyTo === messageId);
    if (existing && existing.status !== 'streaming') return { ok: true, duplicate: true, id: existing.id };

    const now = new Date().toISOString();
    const reply = existing ?? {
      id: newId(), role: 'agent', text: '', candidateIds: [], replyTo: messageId,
      revision, status: 'streaming', updates: [], createdAt: now,
    };
    if (text !== undefined) {
      const part = reply.updates.find(update => streamed ? update.streamId === streamId : updateId && update.updateId === updateId);
      if (part && (!streamed || sequence <= part.sequence)) return { ok: true, duplicate: true, id: reply.id };
      const totalChars = reply.updates.reduce((sum, update) => sum + update.text.length, 0) - (part?.text.length ?? 0) + text.length;
      if (totalChars > MAX_CHAT_PROGRESS_CHARS || (!part && reply.updates.length >= MAX_CHAT_PROGRESS_UPDATES)) {
        throw new HttpError(413, 'progress-limit', 'This reply reached the progress update limit. Send the final answer.');
      }
      if (part) Object.assign(part, { sequence, text });
      else reply.updates.push({ streamId, sequence, updateId, text });
    }
    asked.workedAt = now;
    if (!existing) this.chat.push(reply);
    this.touchViewer();
    this.bump();
    return { ok: true, duplicate: false, id: reply.id };
  }

  /**
   * Publish the invoking agent's reply to a host message or mailbox event.
   * The same endpoint publishes an explicit question to the viewer before the agent asks it in the host chat.
   *
   * @example
   * await session.respond({ messageId, revision, text, expectsReply: true, replyOptions: ['Keep it', 'Review removal'] });
   */
  async respond({ messageId, revision, text, candidateIds, expectsReply, replyOptions }) {
    if (expectsReply === false && replyOptions) throw new HttpError(400, 'invalid-field', 'Reply options require a question that expects an answer.');
    const message = this.mailbox.get(messageId);
    let asked = this.chat.find(entry => entry.id === messageId);
    const fromHost = asked?.role === 'user' && asked.origin === 'host';
    const status = fromHost ? 'ok' : await this.mailbox.answer(messageId);
    if (status === 'unknown') throw new HttpError(404, 'unknown-message', 'No such message.');
    if (status === 'not-delivered') throw new HttpError(409, 'not-delivered', 'Message was not delivered to the agent yet.');
    // An assessment can acknowledge the event before the first text reply.
    const previous = this.chat.find(entry => entry.role === 'agent' && entry.replyTo === messageId);
    if (previous && previous.status !== 'streaming') return { ok: true, duplicate: true, id: previous.id, stale: previous.stale };
    // Attachment changes are reflected by composer chips; acknowledging them creates no chat bubble.
    if (message?.kind === 'context-changed') return { ok: true, contextAcknowledged: true };
    asked ??= this.chat.find(entry => entry.id === messageId);
    if (asked) asked.status = 'answered';
    const questionRevision = asked?.revision ?? message?.payload?.revision;
    const stale = revision !== this.revision || (questionRevision !== undefined && questionRevision !== revision);
    const id = previous?.id ?? newId();
    const question = replyOptions ? { expectsReply: true, replyOptions } : expectsReply === undefined ? {} : { expectsReply };
    const final = {
      id, role: 'agent', text, candidateIds: candidateIds ?? asked?.candidateIds ?? [], replyTo: messageId,
      revision, stale, status: 'answered', ...question, createdAt: previous?.createdAt ?? new Date().toISOString(),
    };
    if (previous) Object.assign(previous, final);
    else this.chat.push(final);
    // Give the user time to read and follow up when a question or a delayed answer first arrives.
    if (!stale && (asked?.role === 'user' || question.expectsReply)) this.touchViewer();
    this.bump();
    if (asked?.role === 'user') {
      try {
        this.onChatResolved?.(messageId);
      } catch {
        // Host listener teardown cannot invalidate a published reply.
      }
    }
    return { ok: true, duplicate: false, id, stale };
  }

  // ---------------------------------------------------------------- viewer actions

  assertLive() {
    if (this.ended || this.stopping) throw new HttpError(409, 'session-ended', 'This session has ended.');
    if (this.paused) throw new HttpError(409, 'session-paused', 'The session is paused. Resume before requesting new actions.');
  }

  assertRevision(scanId, revision) {
    if (scanId !== this.scanId || revision !== this.revision) throw new HttpError(409, 'stale-revision', 'The scan changed. Reload the current state.');
  }

  /**
   * Identify the latest explicit question users can answer in either chat surface.
   * State polling uses the same timeline as reply submission, so responding once closes its choices everywhere.
   *
   * @example
   * const question = session.outstandingQuestion();
   */
  outstandingQuestion() {
    const latest = this.chat.findLast(entry => entry.role === 'agent' && entry.expectsReply && !entry.stale && entry.revision === this.revision);
    return latest && !this.chat.some(entry => entry.role === 'user' && entry.replyTo === latest.id) ? latest : null;
  }

  /**
   * Bind a chat reply to the current question and retrieve its original discussion context.
   * Explicit question IDs protect UI clicks and host retries from answering a different prompt.
   *
   * @throws When the supplied prompt is stale or a reply is already being posted.
   * @example
   * const { question, source } = session.chatReplyContext(questionId);
   */
  chatReplyContext(questionId) {
    const question = this.outstandingQuestion();
    if ((questionId && question?.id !== questionId) || (question && sendingChatReplies.has(question))) {
      throw new HttpError(409, 'stale-question', 'This question already has a reply or is no longer current.');
    }
    const source = question ? this.chat.find(entry => entry.id === question.replyTo) : undefined;
    return { question, source };
  }

  /**
   * Resolve only scan IDs supplied by a chat surface; both surfaces share these exact references.
   * @returns Displayable names and absolute paths captured for the message.
   */
  chatReferences(ids) {
    return [...new Set(ids)].map(id => {
      const index = this.scan?.tree.indexOf(id);
      if (index === undefined || this.scan.tree.nodes[index].removed) throw new HttpError(409, 'unknown-candidate', 'The selected item is no longer available.');
      const candidate = this.ensureCandidate(index);
      return { id, name: path.basename(candidate.path) || candidate.path, path: candidate.path, kind: candidate.kind };
    });
  }

  /**
   * Add or remove an attachment when the viewer edits its composer.
   * The mailbox wakes the invoking agent so it can show the same context in the host chat.
   */
  async editChatContext({ scanId, revision, candidateId, action }) {
    this.assertLive();
    this.assertRevision(scanId, revision);
    const previous = this.chatContext;
    if (action === 'add' && !previous.some(ref => ref.id === candidateId)) {
      if (previous.length >= 16) throw new HttpError(400, 'context-full', 'Up to 16 items can be attached.');
      this.chatContext = [...previous, ...this.chatReferences([candidateId])];
    } else if (action === 'remove') {
      this.chatContext = previous.filter(ref => ref.id !== candidateId);
    } else if (action === 'clear') {
      this.chatContext = [];
    }
    // Repeated clicks and removing an absent item are idempotent.
    if (previous.length !== this.chatContext.length) {
      await this.mailbox.post('context-changed', { scanId, revision, context: this.chatContext });
    }
    return { context: this.chatContext };
  }

  /**
   * Record a question the invoking agent received in the host chat.
   * The host reuses its request ID on retry. Its question never re-enters the viewer mailbox.
   */
  hostChat({ scanId, revision, messageId, text, candidateIds, questionId }) {
    const previous = this.chat.find(entry => entry.id === messageId);
    if (previous) {
      if (previous.origin !== 'host' || previous.text !== text || previous.revision !== revision || scanId !== this.scanId ||
          (questionId && previous.replyTo !== questionId) ||
          (candidateIds && canonicalJson(candidateIds) !== canonicalJson(previous.candidateIds))) throw new HttpError(409, 'message-conflict', 'The message ID has already been used.');
      return { id: previous.id, context: previous.context, worktrees: previous.worktrees, replyTo: previous.replyTo, duplicate: true };
    }
    this.assertLive();
    this.assertRevision(scanId, revision);
    if (this.mailbox.get(messageId) || this.chatSubmissions.has(messageId)) throw new HttpError(409, 'message-conflict', 'The message ID has already been used.');
    const { question, source } = this.chatReplyContext(questionId);
    const context = this.chatReferences(candidateIds ?? (question ? source?.candidateIds ?? [] : this.chatContext.map(ref => ref.id)));
    const replyContext = question ? { replyTo: question.id, worktrees: source?.worktrees } : {};
    this.chat.push({ id: messageId, origin: 'host', role: 'user', text, context, candidateIds: context.map(ref => ref.id), ...replyContext, revision, status: 'pending', createdAt: new Date().toISOString() });
    this.touchViewer();
    this.bump();
    if (this.onHostChat) Promise.resolve().then(() => this.onHostChat({ messageId, revision })).catch(() => {});
    return { id: messageId, context, ...replyContext, duplicate: false };
  }

  /**
   * Publish viewer input with its captured context and reserve its request ID before writing.
   * A retry after a network failure shares the original result, including a choice already closed.
   *
   * @example
   * await session.postChat({ scanId, revision, requestId, candidateIds: [], text });
   */
  async postChat(request) {
    const { requestId } = request;
    if (!requestId) return this.recordViewerChat(request);

    const fingerprint = canonicalJson(request);
    const previous = this.chatSubmissions.get(requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new HttpError(409, 'message-conflict', 'The message ID has already been used.');
      return previous.result;
    }
    if (this.mailbox.get(requestId) || this.chat.some(entry => entry.id === requestId)) {
      throw new HttpError(409, 'message-conflict', 'The message ID has already been used.');
    }
    const result = this.recordViewerChat(request);
    this.chatSubmissions.set(requestId, { fingerprint, result });
    try {
      return await result;
    } catch (error) {
      this.chatSubmissions.delete(requestId);
      throw error;
    }
  }

  /** Resolve the current revision, question and attachment snapshot for {@link Session.postChat}. */
  async recordViewerChat({ scanId, candidateIds = [], revision, text, inventoryId, worktreeIndexes, questionId, optionIndex, requestId }) {
    this.assertLive();
    if (scanId !== this.scanId) throw new HttpError(409, 'stale-scan', 'Unknown scan.');
    if (!this.scan) throw new HttpError(409, 'scan-running', 'The scan has not started yet.');
    if (revision !== undefined) this.assertRevision(scanId, revision);
    const { question, source } = this.chatReplyContext(questionId);
    const answer = optionIndex === undefined ? text : question?.replyOptions?.[optionIndex];
    if (answer === undefined) throw new HttpError(400, 'invalid-option', 'Choose an option displayed in the current question.');
    const context = this.chatReferences(candidateIds.length ? candidateIds : source?.candidateIds ?? []);
    const candidates = context.map(ref => this.candidates.get(ref.id));
    const attached = question ? { replyTo: question.id, worktrees: source?.worktrees } : {};
    if (inventoryId !== undefined || worktreeIndexes !== undefined) {
      if (!inventoryId || !worktreeIndexes || revision === undefined) throw new HttpError(400, 'invalid-field', 'A worktree discussion needs the inventory, indexes and scan revision.');
      const inventory = this.toolInventory;
      if (inventory?.id !== inventoryId || inventory.revision !== revision) throw new HttpError(409, 'plan-stale', 'Refresh the developer storage list.');
      attached.worktrees = worktreeIndexes.map(index => {
        const item = inventory.items[index];
        if (item?.type !== 'worktree') throw new HttpError(409, 'not-eligible', 'A selected worktree is no longer in the inventory.');
        return this.viewToolItem(item, index);
      });
    }
    const questionRevision = this.revision;
    // Reserve the prompt during the asynchronous mailbox write so two surfaces cannot answer it twice.
    if (question) sendingChatReplies.add(question);
    try {
      const message = await this.mailbox.post('chat', { scanId, revision: questionRevision, text: answer, candidates: candidates.map((candidate) => this.candidateContext(candidate)), ...attached }, requestId);
      this.chat.push({ id: message.id, origin: 'viewer', role: 'user', text: answer, context, candidateIds: context.map(ref => ref.id), ...attached, revision: questionRevision, status: 'pending', createdAt: message.createdAt });
      this.browserConnection.request();
      this.bump();
      return { id: message.id };
    } finally {
      if (question) sendingChatReplies.delete(question);
    }
  }

  setSelection({ scanId, revision, candidateIds, selected }) {
    this.assertLive();
    this.assertRevision(scanId, revision);
    const items = candidateIds.map((id) => {
      const candidate = this.candidates.get(id);
      if (!candidate) throw new HttpError(404, 'unknown-candidate', 'Unknown candidate.');
      this.evaluate(candidate);
      return candidate;
    });
    if (selected) {
      const chosen = [];
      for (const candidate of items) {
        if (!eligibleAction(candidate)) throw new HttpError(409, 'not-eligible', `${candidate.name} cannot be selected (${candidate.risk}).`);
        const others = [...this.candidates.values()].filter((other) => other.selected && other.id !== candidate.id);
        if (findOverlap(candidate.path, [...others, ...chosen])) throw new HttpError(409, 'overlap', `${candidate.name} overlaps another selected item.`);
        chosen.push(candidate);
      }
    }
    for (const candidate of items) {
      candidate.selected = selected;
      candidate.userUnchecked = !selected;
    }
    this.invalidatePlans();
    this.bump();
    return { ok: true, epoch: this.epoch };
  }

  /**
   * Stage one user-chosen scanned file or folder for reversible cleanup.
   * The viewer calls this when the user checks an unassessed item. The
   * decision binds the directory digest so later planning cannot add contents.
   *
   * @example
   * await session.stageMapTrash({ scanId, revision, candidateId });
   */
  async stageMapTrash({ scanId, revision, candidateId }) {
    this.assertLive();
    this.assertRevision(scanId, revision);
    if (this.phase !== 'complete' || this.running) throw new HttpError(409, 'scan-not-complete', 'Cleanup needs a complete scan.');
    const index = this.scan.tree.indexOf(candidateId);
    if (index === undefined) throw new HttpError(404, 'unknown-candidate', 'No such candidate in this revision.');
    const target = this.candidates.get(candidateId) ?? this.scannedTarget(index);
    if (target.assessment) throw new HttpError(409, 'not-eligible', 'Review the available action for this item.');
    const reject = (reason) => { throw new HttpError(409, 'not-eligible', reason); };
    const protection = mapTrashReason(target, this.policyCtx);
    if (protection) reject(protection);
    if (target.decision?.mapTrashDigest) return this.setSelection({ scanId, revision, candidateIds: [candidateId], selected: true });

    const epoch = this.epoch;
    const env = { policy: this.policyCtx, uid: this.config.uid };
    const rechecked = await recheckTarget({ ...target, mapTrash: true }, env).catch(() => 'Contents could not be rechecked.');
    if (rechecked) reject(rechecked);
    const readiness = await checkRecipe('trash', { ...target, mapTrash: true }, this.recipeCtx);
    if (!readiness.ok) reject(readiness.reason);
    const snapshot = await subtreeDigest(target.path, { mapTrash: true }).catch(() => null);
    if (!snapshot) reject('Contents could not be rechecked.');
    if (snapshot.protectedReason) reject(snapshot.protectedReason);

    // Recheck consent once after metadata reads and before changing selection.
    this.assertLive();
    this.assertRevision(scanId, revision);
    if (this.epoch !== epoch || this.phase !== 'complete' || this.running) throw new HttpError(409, 'plan-stale', 'The selection or assessment changed while preparing the plan.');
    const overlap = findOverlap(target.path, [...this.candidates.values()].filter((other) => other.selected && other.id !== candidateId));
    if (overlap) throw new HttpError(409, 'overlap', `Overlaps selected item ${overlap.name}.`);
    const candidate = this.ensureCandidate(index);
    candidate.decision = { choice: 'trash', revision, decidedAt: new Date().toISOString(), mapTrashDigest: snapshot.digest };
    candidate.reclaimableBytes = '0';
    this.evaluate(candidate);
    return this.setSelection({ scanId, revision, candidateIds: [candidateId], selected: true });
  }

  /**
   * Apply the choice the viewer made for this folder while its displayed decision is current.
   *
   * @param ifDecision - Optional previous choice, or "none" when the viewer showed no choice.
   * @example
   * await session.decide({ candidateId, revision, choice: 'trash' }, 'none');
   */
  async decide({ candidateId, revision, choice }, ifDecision = null) {
    this.assertLive();
    const candidate = this.candidates.get(candidateId);
    if (!candidate) throw new HttpError(404, 'unknown-candidate', 'Unknown candidate.');
    if (revision !== this.revision || candidate.revision !== revision) throw new HttpError(409, 'stale-revision', 'The scan changed. Review this item again.');
    this.evaluate(candidate);
    if (candidate.risk !== 'review') throw new HttpError(409, 'not-review', 'Only review-required items take a decision.');
    const previous = candidate.decision;
    const current = previous?.revision === revision ? previous.choice : 'none';
    if (ifDecision !== null && ifDecision !== current) {
      // A retried addition can observe its own selection. A newer Keep or removal must win.
      if (choice === 'trash' && current === 'trash' && candidate.selected) return { ok: true, choice, selected: true };
      throw new HttpError(409, 'stale-decision', 'The review decision changed.');
    }
    if (choice === 'trash' && candidate.decision?.mapTrashDigest) return { ...await this.stageMapTrash({ scanId: this.scanId, revision, candidateId }), choice, selected: true };
    const decision = { choice, revision, decidedAt: new Date().toISOString() };
    let result = { ok: true, choice, selected: false };
    if (choice === 'trash') {
      const assessment = candidate.assessment;
      const readiness = await checkRecipe('trash', candidate, candidate.reviewKind ? this.recipeCtx : this.cachedRecipeCtx);
      this.assertLive();
      // Keep the previous decision in force while checking usage. A concurrent choice or reassessment wins.
      if (this.revision !== revision || this.candidates.get(candidateId) !== candidate || candidate.decision !== previous || candidate.assessment !== assessment) {
        return { ok: false, selected: false, reason: 'The review decision changed.' };
      }
      this.evaluate(candidate);
      if (candidate.risk !== 'review') {
        if (current === 'trash') candidate.decision = null;
        candidate.selected = false;
        this.invalidatePlans();
        this.bump();
        return { ok: false, selected: false, reason: candidate.reason };
      }
      const others = [...this.candidates.values()].filter((other) => other.selected && other.id !== candidate.id);
      const overlap = findOverlap(candidate.path, others);
      if (!readiness.ok || overlap) {
        if (current === 'trash') candidate.decision = null;
        result = { ok: false, choice, selected: false, reason: readiness.ok ? `Overlaps selected item ${overlap.name}.` : readiness.reason };
      } else {
        candidate.decision = decision;
        candidate.selected = true;
        candidate.userUnchecked = false;
        result.selected = true;
      }
    } else {
      candidate.decision = decision;
      candidate.selected = false;
    }
    if (choice === 'investigate') {
      const message = await this.mailbox.post('investigate', { scanId: this.scanId, revision: this.revision, candidates: [this.candidateContext(candidate)], text: `Investigate further: ${candidate.question ?? candidate.path}` });
      this.chat.push({ id: message.id, role: 'user', text: `Investigate further: ${candidate.name}`, candidateIds: [candidate.id], revision: this.revision, status: 'pending', createdAt: message.createdAt });
      this.browserConnection.request();
    }
    for (const item of this.candidates.values()) this.evaluate(item);
    result.selected = candidate.selected;
    this.invalidatePlans();
    this.bump();
    return result;
  }

  /**
   * Require fresh worktree decisions after a revision change.
   * {@link Session.startScan} and {@link Session.applyOutcomes} call this when replacing scan evidence.
   *
   * @example
   * session.resetToolReview();
   */
  resetToolReview() {
    this.toolInventory = null;
    this.agentWorktreeInventory = null;
    this.worktreeDecisions.clear();
    this.keptWorktrees.clear();
    this.worktreeReviewVersion += 1;
  }

  /**
   * Expose display metadata while keeping worktree identities and digests private.
   * {@link Session.inspectTools} and {@link Session.postChat} use the same projection.
   *
   * @example
   * const row = session.viewToolItem(item, index);
   */
  viewToolItem(item, index) {
    const { type, group, name, path, detail, bytes, blocked, objectId, generated } = item;
    const row = { index, type, group, name, path, detail, bytes, blocked, objectId, generated, selectionKey: item.selectionKey };
    if (type !== 'worktree') return row;
    const { blockDetail: detailInfo, residue = [], residueTruncated = false } = item;
    const review = item.review ? { key: item.review.key, paths: item.review.paths } : null;
    const blockDetail = detailInfo ? { reason: detailInfo.reason, path: detailInfo.path } : null;
    const kept = this.keptWorktrees.has(item.nodeId);
    return { ...row, blocked: kept && !blocked ? 'wtKept' : blocked, blockDetail, residue, residueTruncated, review,
      decision: kept ? 'keep' : this.worktreeDecisions.get(review?.key) ?? null };
  }

  /** Refresh the role's inventory with server-owned targets bound to this scan revision. */
  async inspectTools({ scanId, revision }, viewerRequest = true) {
    this.assertRevision(scanId, revision);
    if (this.phase !== 'complete') throw new HttpError(409, 'scan-not-complete', 'Wait for the scan to finish.');
    const epoch = this.epoch;
    const inventory = await inspectToolStorage(this);
    this.assertRevision(scanId, revision);
    if (this.phase !== 'complete' || this.running) throw new HttpError(409, 'not-ready', 'Wait for the scan to finish.');
    if (this.epoch !== epoch) throw new HttpError(409, 'plan-stale', 'Refresh the developer storage list.');
    const id = newId();
    if (viewerRequest) {
      this.toolInventory = { ...inventory, id, revision };
    } else {
      // Agent inventory refreshes never replace the viewer's selection indexes.
      const rows = inventory.items.filter(item => item.type === 'worktree' && item.blocked === 'wtIgnored' && item.review);
      this.agentWorktreeInventory = new Map(rows.map(item => [item.review.key, item.nodeId]));
    }
    return { id, scanId, revision, worktreeReviewVersion: this.worktreeReviewVersion, context: inventory.engine?.context ?? null,
      engineKey: inventory.engine ? sha256(canonicalJson(inventory.engine)) : null, unavailable: inventory.unavailable,
      items: inventory.items.map((item, index) => this.viewToolItem(item, index)) };
  }

  /**
   * Record explicit decisions from the viewer list or its optional host conversation.
   * Both entry points refer to server-owned evidence and recheck Git before applying a decision.
   *
   * @throws When any key is missing, stale, or changed while the batch was being checked.
   * @example
   * await session.reviewWorktrees({ scanId, revision, decisions: [{ key, decision: 'keep' }] });
   */
  async reviewWorktrees({ scanId, revision, decisions, inventoryId, worktreeReviewVersion }) {
    this.assertLive();
    this.assertRevision(scanId, revision);
    if (this.phase !== 'complete' || this.running) throw new HttpError(409, 'not-ready', 'Wait for the scan or cleanup to finish.');
    const viewerRequest = inventoryId !== undefined;
    const source = viewerRequest ? 'toolInventory' : 'agentWorktreeInventory';
    const inventory = this[source];
    if (viewerRequest && inventory?.id !== inventoryId) throw new HttpError(409, 'stale-worktree-review', 'Load the current tool inventory before recording these decisions.');
    const nodes = viewerRequest
      ? new Map(inventory.items.filter(item => item.review).map(item => [item.review.key, item.nodeId]))
      : inventory;
    const nodeIds = decisions.map(({ key }) => nodes?.get(key));
    const changes = decisions.some(({ key, decision }) => this.worktreeDecisions.get(key) !== decision);
    if (nodeIds.includes(undefined) || (viewerRequest && changes && worktreeReviewVersion !== this.worktreeReviewVersion)) {
      throw new HttpError(409, 'stale-worktree-review', 'Load the current tool inventory before recording these decisions.');
    }
    const epoch = this.epoch;
    const fresh = await inspectWorktrees(this, nodeIds);
    this.assertLive();
    this.assertRevision(scanId, revision);
    // Validate the entire batch before changing a decision or invalidating any plan.
    if (this.epoch !== epoch || this.running || inventory !== this[source] || fresh.some((item, index) =>
      item?.blocked !== 'wtIgnored' || item.review?.key !== decisions[index].key)) {
      throw new HttpError(409, 'stale-worktree-review', 'Worktree evidence changed. Refresh the inventory and review it again.');
    }
    this.touchViewer();
    if (changes) {
      for (const [index, { key, decision }] of decisions.entries()) {
        const nodeId = nodeIds[index];
        const previousKeep = this.keptWorktrees.get(nodeId);
        if (previousKeep && previousKeep !== key) this.worktreeDecisions.delete(previousKeep);
        if (decision === 'keep') this.keptWorktrees.set(nodeId, key);
        else this.keptWorktrees.delete(nodeId);
        this.worktreeDecisions.set(key, decision);
      }
      // A host answer prepared before the viewer's choice needs fresh evidence and consent.
      if (viewerRequest) this.agentWorktreeInventory = null;
      this.invalidatePlans();
      this.worktreeReviewVersion += 1;
      this.bump();
    }
    return { scanId, revision, worktreeReviewVersion: this.worktreeReviewVersion, decisions };
  }

  /**
   * Prepare the shared manifest with server-owned developer storage indexes.
   * The viewer uses this when any worktree or Docker object is selected.
   *
   * @example
   * await session.createToolPlan({ scanId, revision, inventoryId, indexes: [0], candidateIds: [id] }, viewer);
   */
  async createToolPlan({ scanId, revision, inventoryId, indexes, candidateIds = [] }, viewer) {
    return this.createPlan({ scanId, revision, candidateIds }, viewer, { inventoryId, indexes });
  }

  /**
   * Build the exact manifest for the selected candidates, recheck identities,
   * compute metadata digests, and seal it with a single-use nonce.
   */
  async createPlan({ scanId, revision, candidateIds }, viewer, toolSelection) {
    this.assertLive();
    this.assertRevision(scanId, revision);
    if (this.phase !== 'complete') throw new HttpError(409, 'scan-not-complete', 'Cleanup needs a complete scan.');
    if (this.running) throw new HttpError(409, 'cleanup-running', 'A cleanup is already running.');
    if (!candidateIds.length && !toolSelection?.indexes.length) throw new HttpError(400, 'empty-plan', 'Select at least one item.');
    if (candidateIds.length) for (const candidate of this.candidates.values()) this.evaluate(candidate);
    const planningEpoch = this.epoch;
    const items = candidateIds.map((id) => this.candidates.get(id));
    if (items.some((candidate) => !candidate || !candidate.selected || !eligibleAction(candidate))) throw new HttpError(409, 'not-eligible', 'The plan contains an item that is not selected or not eligible.');
    const inventory = toolSelection ? this.toolInventory : null;
    if (toolSelection && (!inventory || inventory.id !== toolSelection.inventoryId || inventory.revision !== revision)) throw new HttpError(409, 'plan-stale', 'Refresh the developer storage list.');
    const tools = toolSelection?.indexes.map(index => inventory.items[index]) ?? [];
    if (tools.some(item => !item || this.keptWorktrees.has(item.nodeId) ||
      (item.blocked && !(item.blocked === 'wtIgnored' && this.worktreeDecisions.get(item.review?.key) === 'remove')))) {
      throw new HttpError(409, 'not-eligible', 'A selected resource is unavailable.');
    }
    const worktrees = tools.filter(item => item.type === 'worktree');
    const paths = [...items, ...worktrees].map(item => ({ path: path.resolve(item.path) }));
    for (const [position, target] of paths.entries()) {
      if (findOverlap(target.path, paths.filter((_, other) => other !== position))) throw new HttpError(409, 'overlap', 'Parent and child items cannot both be cleaned.');
    }
    if (items.length && worktrees.length && await overlapsWorktrees(items, worktrees)) {
      throw new HttpError(409, 'overlap', 'Parent and child items cannot both be cleaned.');
    }
    const toolEntries = [];
    if (tools.length && !await dockerSelectionCurrent(this.recipeCtx, inventory.engine, tools)) throw new HttpError(409, 'plan-stale', 'A selected resource changed. Refresh the list.');
    for (const item of tools) {
      const entry = await toolEntry(this, item, inventory.engine);
      if (!entry) throw new HttpError(409, 'plan-stale', 'A selected resource changed. Refresh the list.');
      toolEntries.push(entry);
    }
    const conflicts = [];
    const ready = [];
    for (const candidate of items) {
      if (this.epoch !== planningEpoch) throw new HttpError(409, 'plan-stale', 'The selection or assessment changed while preparing the plan.');
      const action = eligibleAction(candidate);
      const operation = action === 'trash' ? 'trash' : operationOf(candidate.assessment.recipe);
      const mapTrashDigest = candidate.decision?.mapTrashDigest;
      let current;
      try {
        current = identityOf(await fsp.lstat(candidate.path, { bigint: true }));
      } catch {
        current = null;
      }
      let digest = null;
      let problem = !current ? 'The item no longer exists.' : identityMismatch(candidate.identity, current) ? 'The item changed since the scan. Rescan and review again.' : null;
      if (!problem && (candidate.reviewKind || mapTrashDigest)) {
        const readiness = await checkRecipe('trash', { ...candidate, mapTrash: Boolean(mapTrashDigest) }, this.recipeCtx);
        if (!readiness.ok) problem = readiness.reason;
      }
      if (!problem) {
        try {
          digest = await subtreeDigest(candidate.path, { lumeBundle: candidate.reviewKind === 'lume-vm' && operation === 'trash', mapTrash: Boolean(mapTrashDigest) });
          if (digest.protectedFound) problem = digest.protectedReason ?? 'A protected item exists inside.';
          else if (digest.boundaryFound) problem = 'Another volume is mounted inside.';
          else if (mapTrashDigest && digest.digest !== mapTrashDigest) problem = 'Contents changed since you selected this item. Review it again.';
        } catch (error) {
          problem = `Contents could not be verified (${error.code}).`;
        }
      }
      if (problem) {
        conflicts.push({ candidateId: candidate.id, path: candidate.path, reason: problem });
        continue;
      }
      ready.push({ candidate, operation, digest });
    }
    // Consent must remain unchanged throughout the asynchronous metadata reads.
    this.assertLive();
    if (this.epoch !== planningEpoch || this.revision !== revision || this.running || (toolSelection && inventory !== this.toolInventory)) throw new HttpError(409, 'plan-stale', 'The selection or assessment changed while preparing the plan.');
    if (conflicts.length) {
      for (const { candidateId } of conflicts) {
        const candidate = this.candidates.get(candidateId);
        candidate.selected = false;
        candidate.decision = null;
        this.evaluate(candidate);
      }
      this.invalidatePlans();
      if (toolSelection) {
        this.bump();
        throw new HttpError(409, 'plan-stale', 'A selected resource changed. Refresh the list.', { conflicts });
      }
    }
    if (!ready.length && !toolEntries.length) {
      this.bump();
      throw new HttpError(409, 'nothing-to-clean', 'No selected item passed the checks.', { conflicts });
    }
    const entries = ready.map(({ candidate, operation, digest }) => {
      const recipe = operation === 'trash' ? 'trash' : candidate.assessment.recipe;
      return {
        action: 'clean', candidateId: candidate.id, recipe, identity: candidate.identity, path: candidate.path, operation,
        subtreeDigest: digest?.digest ?? null, entries: digest?.entries ?? null, allocatedBytes: candidate.allocatedBytes, reclaimableBytes: candidate.reclaimableBytes,
        reason: candidate.reason, consequences: candidate.consequences, irreversible: operation !== 'trash', repoRoot: candidate.repoRoot,
        command: operation === 'cli' ? commandText(recipe, this.cli) : null,
        ...(candidate.decision?.mapTrashDigest ? { mapTrash: true } : {}),
      };
    });
    entries.push(...toolEntries);
    const plan = sealPlan({ scanId, revision, viewerSessionId: viewer.id, epoch: this.epoch, entries });
    this.plans.set(plan.id, plan);
    this.bump();
    return { planId: plan.id, manifestHash: plan.manifestHash, nonce: plan.nonce, expiresAt: plan.expiresAt, entries: entries.map(({ tool, ...entry }) => entry), conflicts, totals: { representedBytes: sumBytes(entries.map((entry) => entry.allocatedBytes)), irreversible: entries.filter((entry) => entry.irreversible).length } };
  }

  async confirmPlan(planId, { manifestHash, nonce }, viewer) {
    this.assertLive();
    const plan = this.plans.get(planId);
    const failure = checkConfirmation(plan, { manifestHash, nonce }, { viewerSessionId: viewer.id, epoch: this.epoch, revision: this.revision });
    if (failure) throw new HttpError(failure.status, failure.code, 'Confirmation rejected. Nothing was changed.');
    if (this.running) throw new HttpError(409, 'cleanup-running', 'A cleanup is already running.');
    plan.consumed = true;
    this.running = this.executePlan(plan).catch((error) => this.log(`plan failed: ${error.stack}`)).finally(() => {
      this.running = null;
      this.bump();
    });
    this.bump();
    return { started: true, planId };
  }

  /** Execute a confirmed plan sequentially, then measure and report. */
  async executePlan(plan) {
    this.phase = 'cleaning';
    this.bump();
    const before = await volumeInfo(this.config.root).catch(() => null);
    const env = { journalFile: this.journalFile, uid: this.config.uid, trashDir: this.config.trashDir, policy: this.policyCtx, recipeCtx: this.recipeCtx, fsOps: this.config.fsOps, cliTimeoutMs: this.config.cliTimeoutMs, executeTool: entry => executeToolEntry(entry, this, () => this.epoch === plan.epoch && !this.stopping), planIsCurrent: () => this.epoch === plan.epoch };
    const results = [];
    for (const entry of plan.entries) {
      const outcome = this.stopping
        ? { operationId: newId(), candidateId: entry.candidateId ?? null, path: entry.path, recipe: entry.recipe, operation: entry.operation ?? 'restore', status: 'skipped', evidenceKind: 'none', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), reason: 'The session stopped before this item.', trashPath: null, recoveryPath: null, allocatedBytes: entry.allocatedBytes ?? '0', cliReportedBytes: null }
        : entry.action === 'restore' ? await restoreEntry(entry, env) : await executeEntry({ ...entry, planId: plan.id }, env);
      results.push(outcome);
      this.outcomes.push(outcome);
      if (entry.action === 'restore' && outcome.status === 'succeeded') {
        const original = this.outcomes.find((item) => item.operationId === entry.operationId);
        if (original) original.restored = true;
      }
      this.bump();
    }
    const after = await volumeInfo(this.config.root).catch(() => null);
    this.volume = after ?? this.volume;
    this.metrics = { planId: plan.id, ...spaceMetricsFor(plan.entries, results, before, after) };
    this.applyOutcomes(results);
    this.phase = 'complete';
    this.touchViewer();
    this.reports = await this.writeAllReports().catch((error) => {
      this.log(`report failed: ${error.stack}`);
      return null;
    });
    this.lastCompletion = { planId: plan.id, operation: plan.entries.some((entry) => entry.action === 'clean') ? 'cleanup' : 'restore', revision: this.revision, counts: countByStatus(results), metrics: this.metrics, reports: this.reports };
    await this.mailbox.post('operation-complete', { scanId: this.scanId, ...this.lastCompletion });
    if (!this.ended) this.browserConnection.request();
    this.bump();
    return results;
  }

  /** Reflect finished operations in the tree as a new revision (affected regions only). */
  applyOutcomes(results) {
    const tree = this.scan.tree;
    for (const outcome of results) {
      if (outcome.status !== 'succeeded' || outcome.operation === 'restore') continue;
      const index = this.candidates.get(outcome.candidateId)?.nodeIndex ?? tree.indexOf(outcome.candidateId);
      if (index === undefined) continue;
      const node = tree.nodes[index];
      const gone = outcome.evidenceKind === 'filesystem-operation' || outcome.evidenceKind === 'observed-missing';
      if (gone) {
        for (const ancestor of tree.ancestors(index)) {
          tree.nodes[ancestor].alloc -= node.alloc;
          tree.nodes[ancestor].logical -= node.logical;
        }
        // Detach every removed descendant so search cannot resurrect stale targets.
        const removed = [index];
        while (removed.length) {
          const current = removed.pop();
          const deleted = tree.nodes[current];
          removed.push(...deleted.children);
          deleted.removed = current !== 0;
          this.candidates.delete(tree.ids[current]);
          if (current !== 0) tree.byId.delete(tree.ids[current]);
        }
        if (node.parent >= 0) {
          const parent = tree.nodes[node.parent];
          parent.children = parent.children.filter((child) => child !== index);
        } else {
          // A narrow scan may target the build folder itself; retain an empty root.
          Object.assign(node, { children: [], small: null, alloc: 0, logical: 0 });
        }
      }
    }
    this.revision += 1;
    this.chatContext = this.chatContext.filter(ref => tree.indexOf(ref.id) !== undefined);
    this.resetToolReview();
    this.invalidatePlans();
    for (const candidate of this.candidates.values()) {
      candidate.revision = this.revision;
      const node = tree.nodes[candidate.nodeIndex];
      candidate.allocatedBytes = String(node.alloc);
      candidate.logicalBytes = String(node.logical);
      if (candidate.selected && !eligibleAction(candidate)) candidate.selected = false;
    }
  }

  async createRestore({ operationId, destinationMode }, viewer) {
    this.assertLive();
    if (this.running) throw new HttpError(409, 'cleanup-running', 'A cleanup is already running.');
    const outcome = this.outcomes.find((item) => item.operationId === operationId && item.operation === 'trash' && item.status === 'succeeded' && item.trashPath && !item.restored);
    if (!outcome) throw new HttpError(404, 'not-restorable', 'No restorable Trash move with that ID.');
    const destinationPath = destinationMode === 'original' ? outcome.path : `${outcome.path}.restored-${newId()}`;
    const occupied = await fsp.lstat(destinationPath).then(() => true, () => false);
    if (occupied) throw new HttpError(409, 'destination-occupied', 'The original location is occupied. Restore beside it instead.', { suggestion: 'sibling' });
    let identity;
    try {
      identity = identityOf(await fsp.lstat(outcome.trashPath, { bigint: true }));
    } catch {
      throw new HttpError(409, 'missing-in-trash', 'The item is no longer in the Trash.');
    }
    if (!outcome.movedIdentity || identityMismatch(outcome.movedIdentity, identity, ['device', 'inode', 'kind'])) {
      throw new HttpError(409, 'changed-in-trash', 'The Trash item no longer matches the item originally moved.');
    }
    const entries = [{ action: 'restore', operationId, destinationMode, destinationPath, identity, trashPath: outcome.trashPath, path: destinationPath, allocatedBytes: outcome.allocatedBytes, irreversible: false, operation: 'restore', recipe: 'trash' }];
    const plan = sealPlan({ scanId: this.scanId, revision: this.revision, viewerSessionId: viewer.id, epoch: this.epoch, entries });
    this.plans.set(plan.id, plan);
    return { planId: plan.id, manifestHash: plan.manifestHash, nonce: plan.nonce, expiresAt: plan.expiresAt, entries, conflicts: [] };
  }

  /** Return a browser download for the exact inert report generated by the runtime. */
  async reportDownload(reports) {
    if (!reports?.snapshot) return null;
    const filename = path.basename(reports.snapshot);
    if (!/^snapshot-[\dTZ-]+\.html$/.test(filename) || reports.snapshot !== path.join(this.config.runDir, 'reports', filename)) return null;
    const flags = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;
    const file = await fsp.open(reports.snapshot, flags).catch(() => null);
    if (!file) return null;
    try {
      if (!(await file.stat()).isFile()) return null;
      return { filename, html: await file.readFile('utf8') };
    } catch {
      return null;
    } finally {
      await file.close();
    }
  }

  async exportSnapshot({ download = false } = {}) {
    const files = await this.writeAllReports();
    this.reports = files;
    this.bump();
    return { snapshot: files.snapshot, reports: files, ...(download ? { download: await this.reportDownload(files) } : {}) };
  }

  async end({ download = false } = {}) {
    if (this.ended) return { ended: true, reports: this.reports, ...(download ? { download: await this.reportDownload(this.reports) } : {}) };
    this.ended = true;
    this.scan?.cancel();
    this.reports = await this.writeAllReports().catch(() => null);
    const result = { ended: true, reports: this.reports, ...(download ? { download: await this.reportDownload(this.reports) } : {}) };
    // Assemble the download before the terminal event can cause the host to stop the runtime.
    await this.mailbox.post('session-ended', { reason: 'The user ended the session in the viewer.' });
    for (const resume of this.pauseWaiters) resume();
    this.browserConnection.request();
    this.bump();
    return result;
  }

  /**
   * Stop for the agent `stop` command: cancel scanning, wait for a running
   * cleanup to record its outcomes (remaining entries are skipped), report.
   */
  async stop() {
    this.stopping = true;
    // Release open HTTP reads before waiting for an in-flight cleanup to finish.
    for (const finish of this.#stateWaiters) finish();
    this.browserConnection.close();
    for (const resume of this.pauseWaiters) resume();
    this.scan?.cancel();
    if (this.running) {
      const finished = await Promise.race([this.running.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 120_000))]);
      if (!finished) throw new HttpError(409, 'operation-in-progress', 'An operation is still running; it will be recorded before stopping. Try again.');
    }
    this.ended = true;
    this.mailbox.close();
    this.reports = await this.writeAllReports().catch(() => this.reports);
    clearInterval(this.timer);
    this.bump();
    setTimeout(() => this.onStopped?.(), 50);
    return { stopped: true, reports: this.reports };
  }

  // ---------------------------------------------------------------- read models

  displayRoot() {
    return this.scan?.tree.nodes.length ? this.scan.tree.pathOf(0) : this.config.root;
  }

  coverage() {
    const stats = this.scan?.stats ?? {};
    const root = this.scan?.tree.nodes[0];
    return { complete: Boolean(root?.complete), phase: this.phase, entries: stats.entries ?? 0, directories: stats.directories ?? 0, denied: stats.denied ?? 0, symlinks: stats.symlinks ?? 0, mounts: stats.mounts ?? 0, hardLinkAliases: stats.hardLinkAliases ?? 0, boundaries: this.scan?.boundaries.slice(0, 200) ?? [] };
  }

  summary() {
    const totals = (risk) => {
      const list = [...this.candidates.values()].filter((candidate) => candidate.risk === risk);
      const top = list.filter((candidate) => !list.some((other) => other !== candidate && candidate.path.startsWith(`${other.path}/`)));
      return { bytes: sumBytes(top.map((candidate) => candidate.allocatedBytes)), count: list.length };
    };
    const scanned = String(this.scan?.tree.nodes[0]?.alloc ?? 0);
    const used = this.volume ? BigInt(this.volume.totalBytes) - BigInt(this.volume.freeBytes) : null;
    const selected = [...this.candidates.values()].filter((candidate) => candidate.selected);
    return {
      freeBytes: this.volume?.freeBytes ?? null,
      totalBytes: this.volume?.totalBytes ?? null,
      scannedBytes: scanned,
      unaccountedBytes: used === null || !this.coverage().complete || BigInt(scanned) > used ? null : String(used - BigInt(scanned)),
      accountingStatus: used === null ? 'unknown' : BigInt(scanned) > used ? 'allocated-exceeds-volume' : !this.coverage().complete ? 'incomplete' : 'comparable',
      safe: totals('safe'),
      review: totals('review'),
      selected: {
        count: selected.length,
        allocatedBytes: sumBytes(selected.map((candidate) => candidate.allocatedBytes)),
        reclaimableBytes: selected.some((candidate) => candidate.reclaimableBytes === null) ? null : sumBytes(selected.map((candidate) => candidate.reclaimableBytes)),
      },
    };
  }

  /**
   * Read POSIX mode bits and account names for the entry opened in the viewer.
   * The scan ID, device and inode bind the result to the selected entry.
   *
   * @example
   * await session.filePermissions({ scanId, revision, candidateId });
   */
  async filePermissions({ scanId, revision, candidateId }) {
    this.assertRevision(scanId, revision);
    const tree = this.scan?.tree;
    const index = tree?.indexOf(candidateId);
    if (index === undefined) throw new HttpError(404, 'unknown-candidate', 'No such entry in this scan.');
    const node = tree.nodes[index];
    const target = tree.pathOf(index);
    // BSD and GNU stat both inspect the link itself by default. Pass only the path from this scan.
    const args = process.platform === 'darwin'
      ? ['-f', '%d\t%i\t%OLp\t%Sp\t%u\t%g\t%Su\t%Sg', target]
      : ['-c', '%d\t%i\t%a\t%A\t%u\t%g\t%U\t%G', '--', target];
    const result = await runFixed('/usr/bin/stat', args, { timeoutMs: 3000, maxBuffer: 4096 });
    this.assertRevision(scanId, revision);
    const [device, inode, octal, symbolic, uid, gid, owner, group] = result.stdout.trimEnd().split('\t');
    if (result.code !== 0 || device !== node.dev || inode !== node.ino || !/^[0-7]{1,4}$/.test(octal)) {
      return { permissions: null };
    }
    return { permissions: { mode: Number.parseInt(octal, 8), symbolic: symbolic.slice(1, 10), uid: Number(uid), gid: Number(gid), owner, group } };
  }

  viewCandidate(candidate) {
    const recipe = candidate.decision?.choice === 'trash' ? 'trash' : candidate.assessment?.recipe ?? candidate.recipe;
    const operation = candidate.risk === 'review' ? 'trash' : recipe ? operationOf(recipe) : null;
    return {
      id: candidate.id, path: candidate.path, name: candidate.name, kind: candidate.kind, revision: candidate.revision,
      allocatedBytes: candidate.allocatedBytes, logicalBytes: candidate.logicalBytes, reclaimableBytes: candidate.reclaimableBytes,
      complete: candidate.complete, risk: candidate.risk, reason: candidate.reason, purpose: candidate.purpose, consequences: candidate.consequences,
      evidence: [...candidate.evidence, ...(recipe && recipe !== 'trash' ? recipeDocs(recipe, candidate.path, this.config.home).map((reference) => ({ kind: 'documentation', reference, checkedAt: 'recipe' })) : [])],
      recipe, operation, command: operation === 'cli' ? commandText(recipe, this.cli) : null, question: candidate.question,
      decision: candidate.decision?.revision === candidate.revision ? candidate.decision.choice : null, selected: candidate.selected,
      userUnchecked: candidate.userUnchecked, category: candidate.category, assessed: Boolean(candidate.assessment),
      reviewTarget: candidate.reviewKind, protectionScope: candidate.assessment?.risk === 'protected' ? candidate.assessment.protectionScope ?? 'subtree' : null,
      ...this.viewMapSelection(candidate),
    };
  }

  /**
   * Describe the current map action for the viewer without registering a candidate.
   *
   * @example
   * const { canStageTrash } = session.viewMapSelection(target);
   */
  viewMapSelection(target) {
    const store = target.kind === 'dir' && (target.flags & FLAG.HAS_GIT_FILE) && worktreeTool(target.path, this.config.home) !== 'otherWorktrees';
    const worktreeScope = target.flags & FLAG.GIT_FILE_ROOT ? 'checkout' : store ? 'collection' : null;
    if (target.decision?.choice === 'keep') return { worktreeScope, canStageTrash: false, cleanupReason: 'Protected: this item is marked Keep.' };
    if (target.assessment || target.decision?.mapTrashDigest) return { worktreeScope, canStageTrash: false, cleanupReason: target.reason };
    const cleanupReason = mapTrashReason(target, this.policyCtx);
    return { worktreeScope, canStageTrash: !cleanupReason, cleanupReason };
  }

  getState(after) {
    if (after === this.seq) return { seq: this.seq, unchanged: true, agent: this.agentStatus() };
    const chat = this.chat.slice(-200).map(({ updates, ...message }) => ({
      ...message,
      stale: message.stale || message.revision !== this.revision,
      ...(updates ? { updates: updates.map(update => update.text) } : {}),
      ...(message.role === 'user' ? {
        delivery: this.mailbox.deliveryOf(message.id),
        claimedAt: this.mailbox.get(message.id)?.claimedAt,
      } : {}),
    }));
    const chatIds = new Set(chat.filter(message => message.role === 'agent' && !message.stale).flatMap(message => message.candidateIds));
    return {
      seq: this.seq, scanId: this.scanId, revision: this.revision, locale: this.config.locale, root: this.displayRoot(), home: this.config.home,
      phase: this.phase, paused: this.paused, chatContext: this.chatContext, completion: this.lastCompletion, progress: this.progress, volume: this.volume, coverage: this.coverage(), summary: this.summary(), agent: this.agentStatus(),
      outstandingQuestionId: this.outstandingQuestion()?.id ?? null,
      worktreeReviewVersion: this.worktreeReviewVersion, worktreeDecisions: Object.fromEntries(this.worktreeDecisions),
      candidates: (() => {
        const visible = [...this.candidates.values()].filter((candidate) => candidate.recipe || candidate.assessment || candidate.risk !== 'unassessed');
        const ordered = visible.filter((candidate) => !isMicroCandidate(candidate)).sort((a, b) => Number(BigInt(b.allocatedBytes) - BigInt(a.allocatedBytes)));
        // The display cap must never hide any of the IDs used in an exact cleanup plan.
        const rows = ordered.filter((candidate, index) => index < 500 || candidate.selected).map((candidate) => this.viewCandidate(candidate));
        // The viewer groups tiny items; agent pages keep stable individual IDs.
        const micro = [...groupBy(visible.filter(isMicroCandidate), (candidate) => candidate.recipe ?? candidate.category ?? 'other').entries()].map(([key, members]) => {
          const parents = [...new Set(members.map((member) => path.dirname(member.path)))];
          return {
            id: `rollup:${key}`, rolledUp: true, count: members.length, paths: members.map((member) => member.path),
            name: translate(this.config.locale, 'tinyItems', { n: members.length }), path: parents.length === 1 ? parents[0] : translate(this.config.locale, 'locations', { n: parents.length }),
            kind: 'dir', revision: this.revision,
            allocatedBytes: sumBytes(members.map((member) => member.allocatedBytes)), logicalBytes: sumBytes(members.map((member) => member.logicalBytes)), reclaimableBytes: null,
            complete: members.every((member) => member.complete), risk: 'unassessed',
            reason: translate(this.config.locale, 'tinyReason', { n: members.length }),
            purpose: '', consequences: [], evidence: [], recipe: members[0].recipe ?? null,
            operation: null, command: null, question: null, decision: null, selected: false,
            userUnchecked: false, category: members[0].category, assessed: false,
          };
        });
        return [...rows, ...micro];
      })(),
      chat,
      chatCandidates: [...chatIds].map(id => this.candidates.get(id)).filter(Boolean).map(candidate => this.viewCandidate(candidate)),
      outcomes: this.outcomes.slice(-500), metrics: this.metrics, ended: this.ended, reports: this.reports, recovered: this.config.recovered ?? [],
    };
  }

  viewNode(index, withPreview) {
    const tree = this.scan.tree;
    const node = tree.nodes[index];
    const id = tree.idOf(index);
    const candidate = this.candidates.get(id);
    const target = candidate ?? this.scannedTarget(index);
    const entry = {
      id, name: index === 0 ? target.path : node.name, path: target.path, kind: node.kind, allocatedBytes: String(node.alloc), logicalBytes: String(node.logical),
      complete: node.kind === 'dir' ? node.complete : true, denied: node.denied, boundary: node.boundary, alias: node.alias,
      category: target.category, risk: target.risk ?? null, selected: target.selected ?? false,
      decision: target.decision?.choice ?? null,
      hasChildren: node.children.length > 0 || Boolean(node.small), small: node.small ? { count: node.small.count, allocatedBytes: String(node.small.alloc) } : null,
      ...this.viewMapSelection(target),
    };
    if (target.risk === 'review') Object.assign(entry, { purpose: target.purpose, question: target.question, reason: target.reason, consequences: target.consequences });
    if (withPreview) {
      entry.children = [...node.children].sort((a, b) => tree.nodes[b].alloc - tree.nodes[a].alloc).slice(0, 6).map((child) => this.viewNode(child, false));
    }
    return entry;
  }

  /** Paginated children (≤300) of a node with previews for the first 40, or a name search. */
  getTree({ parentId, cursor = 0, q = '' }) {
    if (!this.scan?.tree.nodes.length) return { parent: null, ancestors: [], entries: [], other: null, nextCursor: null };
    const tree = this.scan.tree;
    if (q) {
      const needle = q.toLowerCase();
      const hits = [];
      for (let index = 1; index < tree.nodes.length && hits.length < 2000; index += 1) {
        if (!tree.nodes[index].removed && tree.nodes[index].name.toLowerCase().includes(needle)) hits.push(index);
      }
      hits.sort((a, b) => tree.nodes[b].alloc - tree.nodes[a].alloc);
      return { search: q, parent: null, ancestors: [], entries: hits.slice(0, PAGE).map((index) => this.viewNode(index, false)), other: null, nextCursor: null };
    }
    const parentIndex = parentId ? tree.indexOf(parentId) : 0;
    if (parentIndex === undefined) throw new HttpError(404, 'unknown-node', 'That folder is not in the current scan.');
    const node = tree.nodes[parentIndex];
    const children = [...node.children].sort((a, b) => tree.nodes[b].alloc - tree.nodes[a].alloc);
    const page = children.slice(cursor, cursor + PAGE);
    const rest = children.slice(cursor + PAGE);
    const ancestors = [...tree.ancestors(parentIndex)].reverse().map((index) => ({ id: tree.idOf(index), name: index === 0 ? tree.pathOf(0) : tree.nodes[index].name }));
    return {
      parent: this.viewNode(parentIndex, false),
      ancestors,
      entries: page.map((index, position) => this.viewNode(index, cursor === 0 && position < MAP_PREVIEW)),
      other: rest.length ? { count: rest.length, allocatedBytes: String(rest.reduce((sum, index) => sum + tree.nodes[index].alloc, 0)) } : null,
      nextCursor: rest.length ? cursor + PAGE : null,
    };
  }

  async writeAllReports() {
    const summary = this.summary();
    const locale = this.config.locale;
    const t = (key, vars) => translate(locale, key, vars);
    const tree = this.scan?.tree;
    const tiles = tree ? [...tree.nodes[0].children].sort((a, b) => tree.nodes[b].alloc - tree.nodes[a].alloc).slice(0, 60).map((index) => ({
      name: tree.nodes[index].name, path: tree.pathOf(index), allocatedBytes: String(tree.nodes[index].alloc), category: categoryFor(tree.pathOf(index), this.config.home), risk: this.candidates.get(tree.ids[index])?.risk ?? null,
    })) : [];
    const snapshot = {
      generatedAt: new Date().toISOString(), locale, root: this.displayRoot(), revision: this.revision, coverage: this.coverage().complete ? 'complete' : 'partial',
      cards: [
        { label: t('free'), value: formatBytes(summary.freeBytes, locale), note: summary.totalBytes ? t('of', { total: formatBytes(summary.totalBytes, locale) }) : '' },
        { label: t('safeCard'), value: formatBytes(summary.safe.bytes, locale), note: t('items', { n: summary.safe.count }) },
        { label: t('reviewCard'), value: formatBytes(summary.review.bytes, locale), note: t('items', { n: summary.review.count }) },
        { label: t('unaccounted'), value: summary.unaccountedBytes === null ? t('unknown') : formatBytes(summary.unaccountedBytes, locale), note: t(summary.accountingStatus === 'allocated-exceeds-volume' ? 'allocationMismatch' : summary.accountingStatus === 'incomplete' ? 'incompleteAccounting' : summary.accountingStatus === 'unknown' ? 'unknown' : 'outsideScan') },
      ],
      tiles,
      candidates: [...this.candidates.values()].filter((candidate) => candidate.assessment || candidate.recipe).map((candidate) => ({ ...this.viewCandidate(candidate) })),
      outcomes: this.outcomes,
    };
    const files = await writeReports(this.config.runDir, { snapshot, outcomes: this.outcomes, metrics: this.metrics, summary: { scanId: this.scanId, revision: this.revision, root: this.displayRoot(), coverage: this.coverage(), space: summary } });
    await writePrivateJson(path.join(this.config.runDir, 'state.json'), { schemaVersion: 1, scanId: this.scanId, revision: this.revision, phase: this.phase, chat: this.chat, chatContext: this.chatContext, worktreeDecisions: Object.fromEntries(this.worktreeDecisions), candidates: [...this.candidates.values()].map((candidate) => this.viewCandidate(candidate)) });
    return files;
  }
}

function nodeIdentity(node) {
  return { device: node.dev, inode: node.ino, uid: node.uid, mtimeNs: node.mtimeNs, ctimeNs: node.ctimeNs, kind: node.kind === 'dir' ? 'directory' : node.kind };
}

function spaceMetricsFor(entries, results, before, after) {
  return metricsImpl({ entries: entries.filter((entry) => entry.action === 'clean'), outcomes: results, freeBefore: before?.freeBytes, freeAfter: after?.freeBytes });
}


// Reuse `ps`/`lsof` output for a few seconds during assessment batches; the
// executor always uses the uncached runner.
function cachedExec(exec) {
  const cache = new Map();
  return (file, args, options) => {
    if (!['/bin/ps', '/usr/sbin/lsof'].includes(file)) return exec(file, args, options);
    const key = `${file} ${args.join(' ')}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < 5000) return hit.promise;
    const promise = exec(file, args, options);
    cache.set(key, { at: Date.now(), promise });
    return promise;
  };
}
