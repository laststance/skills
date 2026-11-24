// Local HTTP API (loopback only) with separate viewer/agent roles, plus the
// invoking-agent mailbox with leases. No model is called from here: the agent
// that ran `start` polls `next` and answers with `respond` / `assess`.
import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { RECIPES } from './recipes.mjs';
import { UUID_RE, appendJsonl, ensurePrivateDir, newId, newSecret, secretEquals, sha256 } from './util.mjs';

export const LEASE_MS = 60_000;
const SMALL_BODY = 64 * 1024;
const ASSESS_BODY = 1024 * 1024;
const VIEWER_LINK_TTL_MS = 5 * 60_000;

/** Error carrying an HTTP status and a stable code; message is safe to show. */
export class HttpError extends Error {
  constructor(status, code, message = code, extra = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/**
 * Persistent mailbox between the viewer and the invoking agent.
 *
 * Messages are leased to one consumer at a time. An expired lease makes the
 * same message ID deliverable again; answers are idempotent per ID.
 *
 * @example
 * const box = new Mailbox({ file: '/tmp/run/mailbox.jsonl' });
 * await box.post('chat', { text: 'What is this folder?' });
 * const event = await box.next(25_000); // { messageId, kind: 'chat', delivery: 1, ... }
 * await box.answer(event.messageId);    // 'ok', later calls → 'duplicate'
 */
export class Mailbox {
  constructor({ file, leaseMs = LEASE_MS, onChange = () => {}, now = Date.now, spillDir = null }) {
    this.file = file;
    this.leaseMs = leaseMs;
    this.onChange = onChange;
    this.spillDir = spillDir;
    this.now = now;
    this.messages = new Map();
    this.waiters = new Set();
    this.closed = false;
  }

  async post(kind, payload, id = newId()) {
    // A large payload (a full scan brief) spills to a file so the agent's
    // tool output cannot truncate mid-JSON; the event carries the path.
    if (this.spillDir) {
      const payloadBytes = Buffer.byteLength(JSON.stringify(payload));
      if (payloadBytes > SMALL_BODY) {
        await ensurePrivateDir(this.spillDir);
        const file = path.join(this.spillDir, `${id}.json`);
        await fsp.writeFile(file, JSON.stringify(payload, null, 2), { mode: 0o600 });
        payload = { revision: payload.revision, spilled: true, payloadFile: file, payloadBytes, note: 'Full payload too large for the event; read the JSON file at payloadFile.' };
      }
    }
    const message = { id, kind, payload, createdAt: new Date().toISOString(), state: 'pending', deliveries: 0, leaseUntil: 0 };
    await appendJsonl(this.file, { type: 'message', id: message.id, kind, payload, createdAt: message.createdAt });
    this.messages.set(message.id, message);
    this.wake();
    this.onChange();
    return message;
  }

  /** Lease the oldest pending (or lease-expired) message, or return null. */
  take() {
    const now = this.now();
    for (const message of this.messages.values()) {
      if (message.state === 'pending' || (message.state === 'leased' && message.leaseUntil <= now)) {
        message.state = 'leased';
        message.leaseUntil = now + this.leaseMs;
        message.claimedAt = new Date(now).toISOString();
        message.deliveries += 1;
        this.onChange();
        return { messageId: message.id, kind: message.kind, delivery: message.deliveries, redelivered: message.deliveries > 1, createdAt: message.createdAt, payload: message.payload };
      }
    }
    return null;
  }

  /** Wait for a real agent poll, dropping the waiter if its HTTP connection closes. */
  next(timeoutMs, signal) {
    if (this.closed || signal?.aborted) return Promise.resolve(null);
    const ready = this.take();
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve) => {
      const finish = (event) => {
        clearTimeout(timer);
        this.waiters.delete(done);
        signal?.removeEventListener('abort', abort);
        this.onChange();
        resolve(event);
      };
      const abort = () => finish(null);
      const done = () => finish(this.closed ? null : this.take());
      const timer = setTimeout(done, timeoutMs);
      this.waiters.add(done);
      signal?.addEventListener('abort', abort, { once: true });
      this.onChange();
    });
  }

  wake() {
    for (const waiter of [...this.waiters]) waiter();
  }

  /** Extend every active lease (agent heartbeat during long investigations). */
  renew() {
    const now = this.now();
    let renewed = false;
    for (const message of this.messages.values()) {
      if (message.state === 'leased' && message.leaseUntil > now) {
        message.leaseUntil = now + this.leaseMs;
        renewed = true;
      }
    }
    return renewed;
  }

  /** Mark a delivered message answered: 'ok' | 'duplicate' | 'unknown' | 'not-delivered'. */
  async answer(id) {
    const message = this.messages.get(id);
    if (!message) return 'unknown';
    if (message.state === 'answered') return 'duplicate';
    if (message.state !== 'leased') return 'not-delivered';
    message.state = 'answered';
    await appendJsonl(this.file, { type: 'answered', id, at: new Date().toISOString() });
    this.onChange();
    return 'ok';
  }

  get(id) {
    return this.messages.get(id);
  }

  /** Read one message's actual delivery state without claiming it. */
  deliveryOf(id) {
    const message = this.messages.get(id);
    if (!message) return undefined;
    if (message.state === 'answered') return 'acknowledged';
    return message.state === 'leased' && message.leaseUntil > this.now() ? 'claimed' : 'queued';
  }

  /** Return expired deliveries to the queue and let any already waiting consumer claim them. */
  expire() {
    let expired = false;
    const now = this.now();
    for (const message of this.messages.values()) {
      if (message.state !== 'leased' || !message.leaseUntil || message.leaseUntil > now) continue;
      // A late answer from the original recipient is still valid until another poll claims the message.
      message.leaseUntil = 0;
      expired = true;
    }
    if (expired) {
      this.wake();
      this.onChange();
    }
  }

  /** Count active readers and work leases independently of agent status heartbeats. */
  activity() {
    let working = false;
    let queued = false;
    const now = this.now();
    for (const message of this.messages.values()) {
      if (message.state === 'leased' && message.leaseUntil > now) working = true;
      else if (message.state !== 'answered') queued = true;
    }
    return { listening: this.waiters.size > 0, working, queued };
  }

  counts() {
    const counts = { pending: 0, leased: 0, answered: 0 };
    const now = this.now();
    for (const message of this.messages.values()) {
      const state = message.state === 'leased' && message.leaseUntil <= now ? 'pending' : message.state;
      counts[state] += 1;
    }
    return counts;
  }

  close() {
    this.closed = true;
    this.wake();
  }
}

// ---------------------------------------------------------------------------
// Request validation

const isString = (value, max) => typeof value === 'string' && value.length <= max;
const RULES = {
  uuid: (value) => typeof value === 'string' && UUID_RE.test(value),
  indexes: value => Array.isArray(value) && value.length <= 12_000 && value.every(i => Number.isSafeInteger(i) && i >= 0) && new Set(value).size === value.length,
  worktreeIndexes: value => Array.isArray(value) && value.length > 0 && value.length <= 500 && RULES.indexes(value),
  worktreeDecisions: value => Array.isArray(value) && value.length > 0 && value.length <= 500 && value.every(item =>
    item && typeof item === 'object' && Object.keys(item).length === 2 && Object.hasOwn(item, 'key') && Object.hasOwn(item, 'decision') &&
    typeof item.key === 'string' && /^[a-f0-9]{64}$/.test(item.key) && ['keep', 'remove'].includes(item.decision)) &&
    new Set(value.map(item => item.key)).size === value.length,
  uuids: (value) => Array.isArray(value) && value.length <= 500 && value.every((item) => typeof item === 'string' && UUID_RE.test(item)),
  text: (value) => isString(value, 8000) && value.trim().length > 0,
  longText: (value) => isString(value, 16000) && value.trim().length > 0,
  streamId: (value) => isString(value, 200) && value.trim().length > 0 && !/\p{Cc}/u.test(value),
  replyOptions: value => Array.isArray(value) && value.length > 0 && value.length <= 8 &&
    value.every(option => isString(option, 240) && option.length > 0 && option === option.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(option)) &&
    new Set(value).size === value.length,
  int: (value) => Number.isSafeInteger(value) && value >= 0,
  bool: (value) => typeof value === 'boolean',
  token: (value) => isString(value, 200),
};

/**
 * Validate a JSON body against a flat shape; unknown fields are rejected so
 * browser actions cannot smuggle paths or commands.
 *
 * @example
 * validate(body, { scanId: 'uuid', text: 'text' }, ['scanId', 'text']);
 */
export function validate(body, shape, required = Object.keys(shape)) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'invalid-body', 'Body must be a JSON object.');
  for (const key of Object.keys(body)) {
    if (!Object.hasOwn(shape, key)) throw new HttpError(400, 'unknown-field', `Unknown field "${key.slice(0, 40)}".`);
  }
  for (const [key, rule] of Object.entries(shape)) {
    if (body[key] === undefined) {
      if (required.includes(key)) throw new HttpError(400, 'missing-field', `Missing field "${key}".`);
      continue;
    }
    const ok = Array.isArray(rule) ? rule.includes(body[key]) : RULES[rule](body[key]);
    if (!ok) throw new HttpError(400, 'invalid-field', `Invalid field "${key}".`);
  }
  return body;
}

const ASSESSMENT_KEYS = new Set(['candidateId', 'risk', 'purpose', 'reason', 'consequences', 'evidence', 'recipe', 'question', 'reclaimableBytes', 'protectionScope']);

/**
 * Validate one agent assessment. Rejects unknown fields (for example `argv`,
 * `command` or `path`), so an assessment can never carry executable input.
 */
export function validateAssessment(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, 'invalid-assessment', 'Assessment must be an object.');
  for (const key of Object.keys(item)) {
    if (!ASSESSMENT_KEYS.has(key)) throw new HttpError(400, 'unknown-field', `Unknown assessment field "${key.slice(0, 40)}".`);
  }
  const fail = (field) => {
    throw new HttpError(400, 'invalid-field', `Invalid assessment field "${field}".`);
  };
  if (!RULES.uuid(item.candidateId)) fail('candidateId');
  if (!['safe', 'review', 'protected', 'blocked'].includes(item.risk)) fail('risk');
  if (item.protectionScope !== undefined && (item.risk !== 'protected' || !['container', 'subtree'].includes(item.protectionScope))) fail('protectionScope');
  if (!isString(item.purpose, 500)) fail('purpose');
  if (!isString(item.reason, 2000)) fail('reason');
  if (!Array.isArray(item.consequences) || item.consequences.length > 10 || !item.consequences.every((text) => isString(text, 500))) fail('consequences');
  if (!Array.isArray(item.evidence) || item.evidence.length > 12) fail('evidence');
  for (const evidence of item.evidence) {
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) fail('evidence');
    const keys = Object.keys(evidence ?? {});
    if (keys.some((key) => !['kind', 'reference', 'checkedAt'].includes(key))) fail('evidence');
    if (!['local', 'documentation'].includes(evidence.kind) || !isString(evidence.reference, 1000) || !isString(evidence.checkedAt, 40)) fail('evidence');
    if (evidence.kind === 'documentation' && !/^https:\/\/[^\s]+$/.test(evidence.reference)) fail('evidence');
  }
  if (item.recipe !== null && item.recipe !== undefined && !RECIPES.includes(item.recipe)) fail('recipe');
  if (item.question !== null && item.question !== undefined && !isString(item.question, 1000)) fail('question');
  if (item.reclaimableBytes !== null && item.reclaimableBytes !== undefined && !/^\d{1,20}$/.test(String(item.reclaimableBytes))) fail('reclaimableBytes');
  return { ...item, recipe: item.recipe ?? null, question: item.question ?? null, reclaimableBytes: item.reclaimableBytes ?? null };
}

async function readJson(req, limit) {
  const type = req.headers['content-type'] ?? '';
  if (!/^application\/json(\s*;|$)/i.test(type)) throw new HttpError(415, 'unsupported-media-type', 'Use Content-Type: application/json.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'payload-too-large', `Body exceeds ${limit} bytes.`);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new HttpError(400, 'invalid-json', 'Body is not valid JSON.');
  }
}

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const ASSETS = { '/': ['viewer.html', 'text/html; charset=utf-8'], '/viewer.css': ['viewer.css', 'text/css; charset=utf-8'], '/viewer.mjs': ['viewer.mjs', 'text/javascript; charset=utf-8'], '/treemap.mjs': ['treemap.mjs', 'text/javascript; charset=utf-8'], '/i18n.mjs': ['i18n.mjs', 'text/javascript; charset=utf-8'] };

const send = (res, status, body) => {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
};

/**
 * Start the loopback HTTP server for one session.
 *
 * Called by `disk-map.mjs serve`. Binds 127.0.0.1 on an OS-assigned port,
 * enforces exact Host/Origin, separates the agent credential from viewer
 * credentials, and maps routes onto {@link Session} methods.
 *
 * @returns `{ server, port, origin, agentToken, viewerUrl }`.
 * @example
 * const bridge = await startBridge(session, { assetsDir });
 * bridge.viewerUrl; // http://127.0.0.1:PORT/#t=<one-use token>
 */
export async function startBridge(session, { assetsDir }) {
  const agentToken = newSecret();
  const pendingLinks = new Map();
  const viewers = new Map();
  let port = 0;
  let origin = '';

  /**
   * Issue an independent, single-use browser link and remember only its digest.
   * An unused startup link keeps its original lifetime for delayed first opens.
   *
   * @example
   * const viewerUrl = issueViewerLink();
   */
  const issueViewerLink = (ttl = VIEWER_LINK_TTL_MS) => {
    const now = Date.now();
    for (const [key, expiry] of pendingLinks) {
      if (expiry <= now) pendingLinks.delete(key);
    }
    const token = newSecret();
    pendingLinks.set(sha256(token), now + ttl);
    return `${origin}/#t=${token}`;
  };

  const bearer = (req) => /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(req.headers.authorization ?? '')?.[1] ?? null;

  const viewerFor = (req) => {
    const token = bearer(req);
    if (!token) throw new HttpError(401, 'no-session', 'Viewer session required.');
    if (secretEquals(token, agentToken)) throw new HttpError(403, 'wrong-role', 'Agent credentials cannot use viewer endpoints.');
    const viewer = viewers.get(sha256(token));
    if (viewer) return viewer;
    throw new HttpError(401, 'session-expired', 'Viewer session is missing or expired.');
  };

  const requireAgent = (req) => {
    const token = bearer(req);
    if (!token) throw new HttpError(401, 'no-session', 'Agent credential required.');
    if (!secretEquals(token, agentToken)) {
      if (viewers.has(sha256(token))) throw new HttpError(403, 'wrong-role', 'Viewer credentials cannot use agent endpoints.');
      throw new HttpError(401, 'session-expired', 'Agent credential is invalid.');
    }
  };

  const routes = async (req, res, url) => {
    const { pathname } = url;
    const method = req.method;
    // Browsers request a favicon implicitly; avoid a misleading console error.
    if (method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204, SECURITY_HEADERS);
      return res.end();
    }
    if (method === 'GET' && ASSETS[pathname]) {
      const [file, type] = ASSETS[pathname];
      const body = await fsp.readFile(path.join(assetsDir, file));
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Security-Policy': CSP });
      return res.end(body);
    }

    if (pathname.startsWith('/api/')) {
      // Browser role: exact Origin on every mutation, never a foreign Origin.
      const requestOrigin = req.headers.origin;
      if (requestOrigin !== undefined && requestOrigin !== origin) throw new HttpError(403, 'bad-origin', 'Cross-origin request rejected.');
      if (method !== 'GET' && requestOrigin !== origin) throw new HttpError(403, 'origin-required', 'Same-origin request required.');
      const site = req.headers['sec-fetch-site'];
      if (site && !['same-origin', 'none'].includes(site)) throw new HttpError(403, 'bad-origin', 'Cross-site request rejected.');

      if (method === 'POST' && pathname === '/api/session') {
        const body = validate(await readJson(req, SMALL_BODY), { token: 'token' });
        const key = sha256(body.token);
        const expiry = pendingLinks.get(key);
        pendingLinks.delete(key);
        if (expiry === undefined || expiry <= Date.now()) throw new HttpError(401, 'session-expired', 'This viewer link expired or was already used. Ask the invoking agent to reopen the viewer.');
        const token = newSecret();
        viewers.set(sha256(token), { id: newId() });
        return send(res, 200, { viewerToken: token, locale: session.config.locale });
      }
      const viewer = viewerFor(req);
      if (method === 'GET' && pathname === '/api/state') {
        const after = Number(url.searchParams.get('after') ?? -1);
        const rawWait = url.searchParams.get('waitMs') ?? '0';
        const waitMs = Number(rawWait);
        if (!/^\d+$/.test(rawWait) || waitMs > 1000) throw new HttpError(400, 'invalid-field', 'waitMs must be an integer between 0 and 1000.');
        // Only scheduled reads wait. Initial loads and refreshes after a click stay immediate.
        if (waitMs) {
          const tab = new AbortController();
          const disconnect = () => tab.abort();
          res.once('close', disconnect);
          try {
            await session.waitForStateChange(after, waitMs, tab.signal);
          } finally {
            res.off('close', disconnect);
          }
          if (res.destroyed) return;
        }
        return send(res, 200, { ...session.getState(after), stateWait: true });
      }
      if (method === 'GET' && pathname === '/api/permissions') {
        const query = Object.fromEntries(url.searchParams);
        if (!/^\d+$/.test(query.revision ?? '')) throw new HttpError(400, 'invalid-field', 'Invalid revision.');
        query.revision = Number(query.revision);
        return send(res, 200, await session.filePermissions(validate(query, { scanId: 'uuid', revision: 'int', candidateId: 'uuid' })));
      }
      if (method === 'GET' && pathname === '/api/tree') {
        const parentId = url.searchParams.get('parentId');
        if (parentId && !UUID_RE.test(parentId)) throw new HttpError(400, 'invalid-field', 'Invalid parentId.');
        return send(res, 200, session.getTree({ parentId, cursor: Number(url.searchParams.get('cursor') ?? 0) || 0, q: (url.searchParams.get('q') ?? '').slice(0, 200) }));
      }
      if (method !== 'POST') throw new HttpError(404, 'not-found', 'Not found.');
      const confirm = /^\/api\/plans\/([0-9a-f-]{36})\/confirm$/.exec(pathname);
      const body = await readJson(req, SMALL_BODY);
      session.touchViewer();
      if (confirm) return send(res, 202, await session.confirmPlan(confirm[1], validate(body, { manifestHash: 'token', nonce: 'token' }), viewer));
      switch (pathname) {
        case '/api/activity':
          validate(body, {});
          return send(res, 200, session.touchViewer());
        case '/api/resume':
          validate(body, {});
          return send(res, 200, { ...session.reconnect(), resumed: true });
        case '/api/reconnect':
          validate(body, {});
          return send(res, 200, session.reconnect());
        case '/api/chat-context': {
          const update = validate(body, { scanId: 'uuid', revision: 'int', action: ['add', 'remove', 'clear'], candidateId: 'uuid' }, ['scanId', 'revision', 'action']);
          if (update.action !== 'clear' && !update.candidateId) throw new HttpError(400, 'invalid-field', 'An item ID is required.');
          return send(res, 200, await session.editChatContext(update));
        }
        case '/api/chat':
          return send(res, 201, await session.postChat(validate(body, { scanId: 'uuid', revision: 'int', candidateIds: 'uuids', text: 'text', inventoryId: 'uuid', worktreeIndexes: 'worktreeIndexes', questionId: 'uuid', requestId: 'uuid' }, ['scanId', 'candidateIds', 'text'])));
        case '/api/chat-choice':
          return send(res, 201, await session.postChat(validate(body, { scanId: 'uuid', revision: 'int', questionId: 'uuid', optionIndex: 'int', requestId: 'uuid' }, ['scanId', 'revision', 'questionId', 'optionIndex'])));
        case '/api/selection':
          return send(res, 200, session.setSelection(validate(body, { scanId: 'uuid', revision: 'int', candidateIds: 'uuids', selected: 'bool' })));
        case '/api/stage-trash':
          return send(res, 200, await session.stageMapTrash(validate(body, { scanId: 'uuid', revision: 'int', candidateId: 'uuid' })));
        case '/api/decisions': {
          const choice = validate(body, { candidateId: 'uuid', revision: 'int', choice: ['keep', 'trash', 'investigate'] });
          const ifDecision = url.searchParams.get('ifDecision');
          if (ifDecision !== null && !['none', 'keep', 'trash', 'investigate'].includes(ifDecision)) throw new HttpError(400, 'invalid-field', 'Unknown previous folder decision.');
          return send(res, 200, await session.decide(choice, ifDecision));
        }
        case '/api/tool-storage':
          return send(res, 200, await session.inspectTools(validate(body, { scanId: 'uuid', revision: 'int' })));
        case '/api/worktree-review':
          return send(res, 200, await session.reviewWorktrees(validate(body, { scanId: 'uuid', revision: 'int', inventoryId: 'uuid', worktreeReviewVersion: 'int', decisions: 'worktreeDecisions' })));
        case '/api/tool-plans':
          return send(res, 201, await session.createToolPlan(validate(body, { scanId: 'uuid', revision: 'int', inventoryId: 'uuid', indexes: 'indexes', candidateIds: 'uuids' }, ['scanId', 'revision', 'inventoryId', 'indexes']), viewer));
        case '/api/plans':
          return send(res, 201, await session.createPlan(validate(body, { scanId: 'uuid', revision: 'int', candidateIds: 'uuids' }), viewer));
        case '/api/restores':
          return send(res, 201, await session.createRestore(validate(body, { operationId: 'uuid', destinationMode: ['original', 'sibling'] }), viewer));
        case '/api/rescan':
          return send(res, 202, await session.rescan(validate(body, { scanId: 'uuid' })));
        case '/api/export':
          return send(res, 201, await session.exportSnapshot(validate(body, { download: 'bool' }, [])));
        case '/api/end':
          return send(res, 200, await session.end(validate(body, { download: 'bool' }, [])));
        default:
          throw new HttpError(404, 'not-found', 'Not found.');
      }
    }

    if (pathname.startsWith('/agent/')) {
      // Agent role: never reachable from a browser page.
      if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] || req.headers['sec-fetch-dest']) throw new HttpError(403, 'bad-origin', 'Browser requests cannot use agent endpoints.');
      requireAgent(req);
      if (method === 'POST' && pathname === '/agent/viewer-link') {
        validate(await readJson(req, SMALL_BODY), {});
        if (session.ended || session.stopping) throw new HttpError(409, 'session-ended', 'This session has ended.');
        // Issuing a link leaves the session's agent lease alone.
        return send(res, 201, { viewerUrl: issueViewerLink() });
      }
      session.touchAgent();
      if (method === 'GET' && pathname === '/agent/next') {
        const timeout = Math.min(Math.max(Number(url.searchParams.get('timeout') ?? 25) || 25, 1), 300);
        const consumer = new AbortController();
        res.once('close', () => consumer.abort());
        const event = await session.nextEvent(timeout * 1000, consumer.signal, { waitResume: url.searchParams.get('waitResume') === '1' });
        if (!consumer.signal.aborted && !res.destroyed) return send(res, 200, event);
        return;
      }
      if (method === 'GET' && pathname === '/agent/status') return send(res, 200, session.agentSummary());
      if (method === 'GET' && pathname === '/agent/tool-storage') return send(res, 200, await session.inspectTools({ scanId: session.scanId, revision: session.revision }, false));
      if (method === 'GET' && pathname === '/agent/candidates') {
        if (!url.searchParams.has('revision')) throw new HttpError(400, 'invalid-field', 'revision is required.');
        return send(res, 200, session.candidatePage({ revision: Number(url.searchParams.get('revision')), kind: url.searchParams.get('kind') ?? 'candidates', cursor: Number(url.searchParams.get('cursor') ?? 0), limit: Number(url.searchParams.get('limit') ?? 20) }));
      }
      if (method !== 'POST') throw new HttpError(404, 'not-found', 'Not found.');
      if (pathname === '/agent/assessments') {
        return send(res, 200, await session.assess(await readJson(req, ASSESS_BODY)));
      }
      const body = await readJson(req, SMALL_BODY);
      switch (pathname) {
        case '/agent/probe':
          return send(res, 200, await session.probeCandidate(validate(body, { candidateId: 'uuid', revision: 'int' })));
        case '/agent/resume':
          validate(body, {});
          return send(res, 200, session.resume());
        case '/agent/host-chat':
          return send(res, 200, session.hostChat(validate(body, { scanId: 'uuid', revision: 'int', messageId: 'uuid', text: 'text', candidateIds: 'uuids', questionId: 'uuid' }, ['scanId', 'revision', 'messageId', 'text'])));
        case '/agent/worktree-review':
          return send(res, 200, await session.reviewWorktrees(validate(body, { scanId: 'uuid', revision: 'int', decisions: 'worktreeDecisions' })));
        case '/agent/heartbeat':
          return send(res, 200, session.heartbeat(validate(body, { passive: 'bool' }, [])));
        case '/agent/progress':
          return send(res, 200, session.publishChatProgress(validate(body, { messageId: 'uuid', revision: 'int', text: 'longText', updateId: 'uuid', streamId: 'streamId', sequence: 'int', delivery: 'int' }, ['messageId', 'revision'])));
        case '/agent/responses':
          return send(res, 200, await session.respond(validate(body, { messageId: 'uuid', revision: 'int', text: 'longText', candidateIds: 'uuids', expectsReply: 'bool', replyOptions: 'replyOptions' }, ['messageId', 'revision', 'text'])));
        case '/agent/stop':
          validate(body, {});
          return send(res, 200, await session.stop());
        default:
          throw new HttpError(404, 'not-found', 'Not found.');
      }
    }
    throw new HttpError(404, 'not-found', 'Not found.');
  };

  const server = http.createServer((req, res) => {
    (async () => {
      if (req.headers.host !== `127.0.0.1:${port}`) throw new HttpError(403, 'bad-host', 'Unexpected Host header.');
      await routes(req, res, new URL(req.url, origin));
    })().catch((error) => {
      if (res.headersSent) return res.destroy();
      if (error instanceof HttpError) {
        if (error.status === 413) res.setHeader('Connection', 'close');
        return send(res, error.status, { error: { code: error.code, message: error.message, ...error.extra } });
      }
      session.log?.(`internal error: ${error.stack ?? error}`);
      return send(res, 500, { error: { code: 'internal', message: 'Internal error. See the run log.' } });
    });
  });
  server.requestTimeout = 60_000;
  server.headersTimeout = 30_000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  port = server.address().port;
  origin = `http://127.0.0.1:${port}`;
  return { server, port, origin, agentToken, viewerUrl: issueViewerLink(Infinity) };
}
