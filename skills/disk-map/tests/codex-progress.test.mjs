import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { connectCodexEvents, createCodexProgress } from '../scripts/lib/codex-progress.mjs';
import { makeFixture, newSession } from './helpers.mjs';

const threadId = '11111111-1111-4111-8111-111111111111';
const anotherThread = '22222222-2222-4222-8222-222222222222';
const turnId = '33333333-3333-4333-8333-333333333333';
const otherTurn = '44444444-4444-4444-8444-444444444444';
const ref = { messageId: '55555555-5555-4555-8555-555555555555', revision: 0, delivery: 1 };
const env = { CODEX_THREAD_ID: threadId, CODEX_HOME: '/private/fixture-codex' };
const turn = () => ({ id: turnId, status: 'inProgress', startedAt: Math.floor(Date.now() / 1000) - 2 });
const assistant = (id, text, extra = {}) => ({ id, text, type: 'agentMessage', phase: 'commentary', ...extra });
const notification = (method, params = {}) => ({ method, params: { threadId, turnId, ...params } });
const metadata = (request) => {
  switch (request.method) {
    case 'initialize': return { userAgent: 'fixture' };
    case 'thread/loaded/list': return { data: [threadId], nextCursor: null };
    case 'thread/turns/list': return { data: [turn()] };
    case 'thread/resume': return { thread: { id: threadId, status: { type: 'active' } }, initialTurnsPage: { data: [turn()] } };
    default: throw new Error('Unexpected Codex call: ' + request.method);
  }
};

/** Supply deterministic App Server metadata and record the connection lifecycle. */
function stubCodex(reply = metadata) {
  const connections = [];
  return { connections, connect: async ({ signal, onEvent, onClose }) => {
    const calls = [];
    const connection = { calls, signal, emit: onEvent, disconnect: onClose, closed: false };
    connections.push(connection);
    return {
      async call(method, params) {
        const request = { method, params };
        calls.push(request);
        return reply(request);
      },
      notify(method) { calls.push({ method }); },
      close() { connection.closed = true; },
    };
  } };
}

test('an unavailable or unloaded invoking thread keeps the manual progress route available', async t => {
  // Arrange
  const fixture = await makeFixture();
  const session = await newSession(fixture);
  t.after(async () => {
    clearInterval(session.timer);
    await fixture.cleanup();
  });
  await session.startScan();
  const { messageId, revision } = ref;
  const hostRef = { messageId, revision };
  session.hostChat({ scanId: session.scanId, ...hostRef, text: 'What created this folder?' });
  const daemon = stubCodex(request => request.method === 'thread/loaded/list'
    ? { data: [anotherThread], nextCursor: null } : metadata(request));
  const mirror = createCodexProgress({ session, env, connect: daemon.connect });

  // Act
  await mirror.track(hostRef);
  daemon.connections[0].emit(notification('item/started', { item: assistant('unrelated-item', 'Do not relay me.') }));
  const unavailable = createCodexProgress({ session, env, connect: async () => { throw new Error('No socket'); } });
  await unavailable.track(hostRef);
  const progress = session.publishChatProgress({ ...hostRef, text: 'Checking the folder metadata.' });
  const partial = session.getState().chat.find(message => message.id === progress.id);
  const final = await session.respond({ ...hostRef, text: 'Next.js created this folder during the build.' });

  // Assert
  assert.deepEqual(daemon.connections[0].calls.map(request => request.method), ['initialize', 'initialized', 'thread/loaded/list']);
  assert.equal(daemon.connections[0].signal.aborted, true);
  assert.equal(daemon.connections[0].closed, true);
  assert.deepEqual(partial.updates, ['Checking the folder metadata.']);
  assert.equal(partial.status, 'streaming');
  assert.equal(final.id, progress.id);
  assert.equal(createCodexProgress({ session, env: {}, connect: daemon.connect }), null);
});

test('turns created after the claim and changed turns are never allowed to publish a reply', async () => {
  // Arrange
  const progress = [];
  const session = { publishChatProgress: update => progress.push(update) };
  const newerDaemon = stubCodex(request => request.method === 'thread/turns/list'
    ? { data: [{ ...turn(), startedAt: Math.floor(Date.now() / 1000) + 5 }] } : metadata(request));
  const changedDaemon = stubCodex(request => request.method === 'thread/resume'
    ? { ...metadata(request), initialTurnsPage: { data: [{ ...turn(), id: otherTurn }] } } : metadata(request));

  // Act
  await createCodexProgress({ session, env, connect: newerDaemon.connect }).track(ref);
  await createCodexProgress({ session, env, connect: changedDaemon.connect }).track(ref);
  for (const daemon of [newerDaemon, changedDaemon]) {
    daemon.connections[0].emit(notification('item/started', { item: assistant('wrong-turn-item', 'Wrong turn.') }));
  }

  // Assert
  assert.equal(newerDaemon.connections[0].calls.some(request => request.method === 'thread/resume'), false);
  assert.equal(changedDaemon.connections[0].closed, true);
  assert.deepEqual(progress, []);
});

test('only public text from exact live items is mirrored and whitespace survives deltas', async () => {
  // Arrange
  const updates = [];
  const daemon = stubCodex();
  const mirror = createCodexProgress({ session: { publishChatProgress: update => updates.push(update) }, env, connect: daemon.connect });
  await mirror.track(ref);
  const { emit, calls } = daemon.connections[0];

  // Act
  emit(notification('item/started', { threadId: anotherThread, item: assistant('foreign-thread', 'Other chat') }));
  emit(notification('item/started', { turnId: otherTurn, item: assistant('foreign-turn', 'Other turn') }));
  emit(notification('item/started', { item: assistant('unknown-phase', 'Unknown', { phase: null }) }));
  emit(notification('item/started', { item: assistant('async', 'Out of scope', { delivery: 'async' }) }));
  emit(notification('item/started', { item: assistant('moderated', 'Withheld', { moderation: { moderated: true } }) }));
  emit(notification('item/started', { item: { id: 'private', type: 'reasoning', content: ['Reasoning'] } }));
  emit(notification('item/completed', { item: { id: 'tool', type: 'commandExecution', aggregatedOutput: 'Tool output' } }));
  emit(notification('item/reasoning/textDelta', { itemId: 'private', delta: 'Reasoning delta' }));
  for (const itemId of ['foreign-thread', 'foreign-turn', 'unknown-phase', 'async', 'moderated', 'private', 'tool', 'orphan']) {
    emit(notification('item/agentMessage/delta', { itemId, delta: 'Uncorrelated delta' }));
  }
  emit(notification('item/completed', { item: assistant('already-started', 'Started before subscription') }));
  emit(notification('item/started', { item: assistant('owned', ' ') }));
  emit(notification('item/agentMessage/delta', { itemId: 'owned', delta: '\n' }));
  emit(notification('item/agentMessage/delta', { itemId: 'owned', delta: 'Checking' }));
  emit(notification('item/agentMessage/delta', { itemId: 'owned', delta: ' the folder.' }));
  emit(notification('item/completed', { item: assistant('owned', ' \nChecking the folder.') }));
  emit(notification('item/started', { item: assistant('owned', 'Replayed item') }));
  emit(notification('item/agentMessage/delta', { itemId: 'owned', delta: 'Late delta' }));
  emit(notification('item/started', { item: assistant('next-reply', '', { phase: 'final_answer' }) }));
  emit(notification('item/started', { item: { id: 'steer', type: 'userMessage', content: ['Additional input'] } }));
  emit(notification('item/agentMessage/delta', { itemId: 'next-reply', delta: 'Answer to additional input' }));

  // Assert
  assert.deepEqual(calls.slice(2), [
    { method: 'thread/loaded/list', params: { limit: 100, cursor: null } },
    { method: 'thread/turns/list', params: { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' } },
    { method: 'thread/resume', params: { threadId, excludeTurns: true, initialTurnsPage: { limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' } } },
  ]);
  assert.deepEqual(updates, [
    { ...ref, streamId: 'owned', sequence: 1, text: ' \nChecking' },
    { ...ref, streamId: 'owned', sequence: 2, text: ' \nChecking the folder.' },
  ]);
  assert.equal(daemon.connections[0].closed, true);
});

test('resolving the exact map reply or losing the socket releases its native subscription', async () => {
  // Arrange
  const daemon = stubCodex();
  const updates = [];
  const mirror = createCodexProgress({ session: { publishChatProgress: update => updates.push(update) }, env, connect: daemon.connect });
  await mirror.track(ref);
  const first = daemon.connections[0];

  // Act
  mirror.finish('an-unrelated-reply');
  assert.equal(first.closed, false);
  mirror.finish(ref.messageId);
  first.emit(notification('item/started', { item: assistant('late', 'Late text') }));
  await mirror.track({ ...ref, delivery: 2 });
  const second = daemon.connections[1];
  second.disconnect();
  second.emit(notification('item/started', { item: assistant('after-close', 'Disconnected text') }));

  // Assert
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, true);
  assert.equal(first.closed && second.closed, true);
  assert.deepEqual(updates, []);
});

/** Encode an unmasked text or close frame for the disposable WebSocket server. */
function webSocketFrame(data, opcode = 1) {
  const payload = Buffer.from(typeof data === 'string' ? data : JSON.stringify(data));
  const header = Buffer.alloc(payload.length < 126 ? 2 : 4);
  header[0] = 0x80 | opcode;
  header[1] = payload.length < 126 ? payload.length : 126;
  if (header.length === 4) header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

/**
 * Exercise Node's real WebSocket client against a Unix socket with no Codex process.
 * The client sends masked, non-fragmented requests smaller than 64 KiB.
 */
async function nativeFixture(t, onRequest) {
  const directory = await fs.mkdtemp('/tmp/disk-map-ws-');
  const socketPath = path.join(directory, 'events.sock');
  const server = http.createServer();
  const streams = new Set();
  const closed = Promise.withResolvers();
  const opened = Promise.withResolvers();
  const requests = [];
  t.after(async () => {
    for (const stream of streams) stream.destroy();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  });
  server.on('upgrade', (request, stream) => {
    streams.add(stream);
    stream.on('close', () => { streams.delete(stream); closed.resolve(); });
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    stream.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    const send = value => stream.write(webSocketFrame(value));
    opened.resolve(send);
    let buffer = Buffer.alloc(0);
    stream.on('data', data => {
      buffer = Buffer.concat([buffer, data]);
      while (buffer.length >= 6) {
        const size = buffer[1] & 127;
        if (size === 126 && buffer.length < 8) return;
        const extended = size === 126;
        const offset = extended ? 4 : 2;
        const length = extended ? buffer.readUInt16BE(2) : size;
        if (buffer.length < offset + 4 + length) return;
        const key = buffer.subarray(offset, offset + 4);
        const payload = buffer.subarray(offset + 4, offset + 4 + length).map((byte, index) => byte ^ key[index % 4]);
        const opcode = buffer[0] & 15;
        buffer = buffer.subarray(offset + 4 + length);
        if (opcode === 8) {
          stream.end(webSocketFrame('', 8));
          return;
        }
        if (opcode !== 1) continue;
        const rpc = JSON.parse(payload.toString('utf8'));
        requests.push(rpc);
        onRequest(rpc, send);
      }
    });
  });
  server.listen(socketPath);
  await once(server, 'listening');
  return { socketPath, opened: opened.promise, closed: closed.promise, requests };
}

test('Node WebSocket over the control socket streams genuine scoped deltas before final publication', { timeout: 8000 }, async t => {
  // Arrange
  const local = await makeFixture();
  const session = await newSession(local);
  t.after(async () => {
    clearInterval(session.timer);
    await local.cleanup();
  });
  await session.startScan();
  const scan = await session.nextEvent(10);
  await session.mailbox.answer(scan.messageId);
  await session.postChat({ scanId: session.scanId, revision: 0, requestId: ref.messageId, text: 'What created this folder?' });
  const event = await session.nextEvent(10);
  assert.equal(event.messageId, ref.messageId);

  const fixture = await nativeFixture(t, (rpc, send) => {
    if (rpc.id === undefined) return;
    if (rpc.method === 'initialize') {
      send({ id: rpc.id, method: 'item/commandExecution/requestApproval', params: { threadId, turnId } });
    }
    send({ id: rpc.id, result: metadata(rpc) });
  });
  const first = Promise.withResolvers();
  const updates = [];
  const publish = session.publishChatProgress.bind(session);
  session.publishChatProgress = update => {
    updates.push(update);
    const result = publish(update);
    first.resolve(result);
    return result;
  };
  const mirror = createCodexProgress({
    session, env,
    connect: options => connectCodexEvents({ ...options, socketPath: fixture.socketPath }),
  });
  session.onChatResolved = mirror.finish;

  // Act
  await mirror.track(ref);
  const send = await fixture.opened;
  send(notification('item/started', { item: assistant('public-item', '') }));
  send(notification('item/agentMessage/delta', { itemId: 'public-item', delta: 'Examining the metadata.' }));
  const publication = await first.promise;
  const interim = session.getState().chat.find(message => message.id === publication.id);
  const final = await session.respond({ messageId: ref.messageId, revision: 0, text: 'It is generated build output.' });
  await fixture.closed;

  // Assert
  assert.deepEqual(fixture.requests.map(request => request.method), ['initialize', 'initialized', 'thread/loaded/list', 'thread/turns/list', 'thread/resume']);
  assert.deepEqual(updates, [{ ...ref, streamId: 'public-item', sequence: 1, text: 'Examining the metadata.' }]);
  assert.equal(interim.status, 'streaming');
  assert.deepEqual(interim.updates, ['Examining the metadata.']);
  assert.equal(final.id, interim.id);
});
