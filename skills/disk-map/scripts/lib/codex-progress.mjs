import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const PUBLIC_PHASES = new Set(['commentary', 'partial_answer', 'final_answer']);
const CONNECT_TIMEOUT = 2500;
const MAX_CHARS = 16000;
const MAX_LOADED_PAGES = 4;
const LATEST_TURN = { limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' };

/** A scoped item can stream only when the host identifies it as public assistant text. */
const visibleAssistant = (item) => item?.type === 'agentMessage' && PUBLIC_PHASES.has(item.phase) &&
  !item.delivery && !item.moderation?.moderated && !item.moderation?.display;

/**
 * Open Node's native WebSocket over the existing, user-owned Codex Unix socket.
 * Node's WebSocket handles framing and validation. Its dispatcher only supplies
 * the local HTTP upgrade, so the helper opens no TCP listener or upstream URL.
 *
 * @example
 * const client = await connectCodexEvents({ socketPath, signal, onEvent });
 */
export async function connectCodexEvents({ socketPath, signal, onEvent, onClose }) {
  const socketFile = await fs.stat(socketPath);
  if (!socketFile.isSocket() || socketFile.uid !== process.getuid()) throw new Error('Codex socket unavailable');

  const dispatcher = {
    dispatch(options, handler) {
      const fields = options.headers;
      const headers = Array.isArray(fields)
        ? Object.fromEntries(Array.from({ length: fields.length / 2 }, (_, i) => [fields[i * 2], fields[i * 2 + 1]]))
        : fields;
      const request = http.request({ socketPath, path: '/', method: 'GET', signal,
        headers: { ...headers, Connection: 'Upgrade', Upgrade: 'websocket' } });
      handler.onConnect?.(reason => request.destroy(reason));
      request.on('upgrade', (response, stream, head) => {
        if (head.length) stream.unshift(head);
        handler.onUpgrade(response.statusCode, response.rawHeaders.map(value => Buffer.from(value, 'latin1')), stream);
      });
      request.on('response', response => { response.resume(); handler.onError(new Error('Codex upgrade unavailable')); });
      request.on('error', error => handler.onError(error));
      request.end();
      return true;
    },
  };
  signal.throwIfAborted();
  const socket = new WebSocket('ws://localhost/', { dispatcher });
  const pending = new Map();
  let serial = 0;
  const close = () => { if (socket.readyState < WebSocket.CLOSING) socket.close(); };
  signal.addEventListener('abort', close, { once: true });
  socket.addEventListener('close', () => {
    signal.removeEventListener('abort', close);
    for (const { reject } of pending.values()) reject(new Error('Codex connection closed'));
    onClose?.();
  });
  socket.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string') return;
    let rpc;
    try { rpc = JSON.parse(data); } catch { close(); return; }
    if (!rpc || typeof rpc !== 'object' || Array.isArray(rpc)) { close(); return; }
    // Server requests have both a method and an ID. This client never answers them.
    if (typeof rpc.method === 'string') {
      if (rpc.id === undefined && rpc.params && typeof rpc.params === 'object') onEvent(rpc);
      return;
    }
    if (rpc.id !== undefined) {
      const request = pending.get(rpc.id);
      if (!request) return;
      if (Object.hasOwn(rpc, 'error')) request.reject(new Error('Codex request unavailable'));
      else if (Object.hasOwn(rpc, 'result')) request.resolve(rpc.result);
    }
  });
  try {
    await once(socket, 'open', { signal: AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT)]) });
  } catch (error) { close(); throw error; }
  const send = message => socket.send(JSON.stringify(message));
  return {
    close, notify: method => send({ method }),
    async call(method, params) {
      const id = ++serial;
      let timer;
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Codex request timeout')), CONNECT_TIMEOUT);
          pending.set(id, { resolve, reject });
          send({ id, method, params });
        });
      } finally { clearTimeout(timer); pending.delete(id); }
    },
  };
}

/**
 * Mirror public messages for the native turn which owns a claimed map question.
 * A public progress post from the invoking agent also works when its desktop
 * process owns the conversation privately. Never open a thread on another host.
 *
 * @example
 * const mirror = createCodexProgress({ session });
 * session.onChatClaim = mirror.track;
 * session.onChatResolved = mirror.finish;
 */
export function createCodexProgress({ session, env = process.env, connect = connectCodexEvents }) {
  const threadId = env.CODEX_THREAD_ID;
  if (!UUID.test(threadId ?? '')) return null;
  const home = env.CODEX_HOME || path.join(os.homedir(), '.codex');
  if (!path.isAbsolute(home)) return null;
  const socketPath = path.join(home, 'app-server-control', 'app-server-control.sock');
  let active = null;

  function finish(messageId) {
    if (!active || (messageId !== undefined && active.ref.messageId !== messageId)) return;
    const previous = active;
    active = null;
    previous.controller.abort();
    previous.client?.close();
  }

  async function track(ref) {
    finish();
    const claimedSecond = Math.floor(Date.now() / 1000);
    const state = { ref, turnId: null, ready: false, controller: new AbortController(), client: null, parts: new Map() };
    active = state;
    function closeOwnedConnection() {
      if (active === state) finish(ref.messageId);
    }
    function publish(itemId, part, text) {
      const bounded = text.slice(0, MAX_CHARS);
      part.received = bounded;
      if (!bounded.trim() || bounded === part.published) return;
      part.published = bounded;
      try {
        const { messageId, revision, delivery } = ref;
        session.publishChatProgress({ messageId, revision, delivery, streamId: itemId, sequence: ++part.sequence, text: bounded });
      } catch { closeOwnedConnection(); }
    }
    function onEvent({ method, params }) {
      if (active !== state || params.threadId !== threadId) return;
      // A new turn, unload, or additional user input ends the exact event's ownership.
      if (method === 'thread/closed' || (method === 'thread/status/changed' && params.status?.type !== 'active') ||
          (method === 'turn/started' && params.turn?.id !== state.turnId) ||
          (method === 'turn/completed' && params.turn?.id === state.turnId)) {
        closeOwnedConnection();
        return;
      }
      if (params.turnId !== state.turnId) return;
      const item = params.item;
      if ((method === 'item/started' || method === 'item/completed') && item?.type === 'userMessage') {
        closeOwnedConnection();
        return;
      }
      if (!state.ready) return;
      if (method === 'item/started' && visibleAssistant(item)) {
        if (typeof item.id !== 'string' || !item.id.trim() || /\p{Cc}/u.test(item.id) || item.id.length > 200 ||
            state.parts.has(item.id) || state.parts.size >= 32) return;
        const part = { received: '', published: '', sequence: 0 };
        state.parts.set(item.id, part);
        if (typeof item.text === 'string') publish(item.id, part, item.text);
      } else if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
        // A delta has no visibility field. Accept it only after a public start event for its exact item.
        const part = state.parts.get(params.itemId);
        if (part && !part.complete) publish(params.itemId, part, part.received + params.delta);
      } else if (method === 'item/completed' && item?.type === 'agentMessage') {
        const part = state.parts.get(item.id);
        if (!part || part.complete) return;
        if (visibleAssistant(item) && typeof item.text === 'string') publish(item.id, part, item.text);
        state.parts.set(item.id, { complete: true });
      }
    }
    try {
      const client = await connect({ socketPath, signal: state.controller.signal, onEvent, onClose: closeOwnedConnection });
      if (active !== state) { client.close(); return; }
      state.client = client;
      await client.call('initialize', { clientInfo: { name: 'disk-map', title: 'Disk Map', version: '1' },
        capabilities: { experimentalApi: true, optOutNotificationMethods: [
          'item/reasoning/summaryTextDelta', 'item/reasoning/textDelta', 'item/commandExecution/outputDelta',
          'item/fileChange/outputDelta', 'item/mcpToolCall/progress', 'item/plan/delta',
        ] } });
      client.notify('initialized');
      // Loaded IDs carry no transcript. Only the daemon already running this exact thread can be joined.
      let cursor = null;
      let loaded = false;
      for (let page = 0; page < MAX_LOADED_PAGES && active === state; page++) {
        const list = await client.call('thread/loaded/list', { limit: 100, cursor });
        loaded = list.data.includes(threadId);
        cursor = list.nextCursor;
        if (loaded || !cursor) break;
      }
      if (!loaded || active !== state) return;
      const page = await client.call('thread/turns/list', { threadId, ...LATEST_TURN });
      const current = page.data[0];
      // Codex reports turn start in seconds. A turn in the claim's second is ambiguous.
      if (current?.status !== 'inProgress' || !current.id || !Number.isFinite(current.startedAt) || current.startedAt >= claimedSecond || active !== state) return;
      state.turnId = current.id;
      const joined = await client.call('thread/resume', { threadId, excludeTurns: true, initialTurnsPage: LATEST_TURN });
      if (active !== state || joined.thread?.id !== threadId || joined.thread?.status?.type !== 'active') return;
      const latest = joined.initialTurnsPage ?? await client.call('thread/turns/list', { threadId, ...LATEST_TURN });
      state.ready = active === state && latest.data[0]?.id === state.turnId && latest.data[0]?.status === 'inProgress';
    } catch {
      // An absent or incompatible socket leaves the agent's regular progress and response channel available.
    } finally {
      if (!state.ready) closeOwnedConnection();
    }
  }
  return { track, finish };
}
