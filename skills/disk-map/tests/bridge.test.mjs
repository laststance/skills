import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Mailbox, startBridge } from '../scripts/lib/bridge.mjs';
import { idFor, makeFixture, newSession, reviewAssessment } from './helpers.mjs';

const assetsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');

/** Raw HTTP request so tests control Host/Origin/headers exactly. */
function request(port, { method = 'GET', route, headers = {}, body, signal }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method, path: route, signal, headers: { Host: `127.0.0.1:${port}`, ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}), ...headers } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: text.startsWith('{') ? JSON.parse(text) : null, text }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function liveBridge() {
  const fx = await makeFixture();
  const session = await newSession(fx);
  await session.startScan();
  const bridge = await startBridge(session, { assetsDir });
  const origin = bridge.origin;
  const token = new URL(bridge.viewerUrl).hash.slice(3);
  const json = { 'Content-Type': 'application/json' };
  const login = await request(bridge.port, { method: 'POST', route: '/api/session', headers: { ...json, Origin: origin }, body: { token } });
  const viewer = { Authorization: `Bearer ${login.json.viewerToken}`, Origin: origin, ...json };
  const agent = { Authorization: `Bearer ${bridge.agentToken}`, ...json };
  const close = async () => {
    bridge.server.close();
    clearInterval(session.timer);
    await fx.cleanup();
  };
  return { fx, session, bridge, origin, viewer, agent, token, close, port: bridge.port };
}

test('opening an entry shows its current POSIX mode and never attributes a replacement file to the old scan', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const target = path.join(live.fx.home, 'Movies/old-demo/take-1.mov');
  const id = idFor(live.session, target);
  const route = `/api/permissions?scanId=${live.session.scanId}&revision=0&candidateId=${id}`;
  await fsp.chmod(target, 0o640);
  // Act
  const read = await request(live.port, { route, headers: live.viewer });
  const stale = await request(live.port, { route: route.replace('revision=0', 'revision=9'), headers: live.viewer });
  await fsp.rename(target, target + '.original');
  await fsp.writeFile(target, 'replacement');
  const replaced = await request(live.port, { route, headers: live.viewer });
  // Assert
  assert.equal(read.status, 200);
  assert.equal(read.json.permissions.mode, 0o640);
  assert.equal(read.json.permissions.symbolic, 'rw-r-----');
  assert.equal(read.json.permissions.uid, process.getuid());
  assert.ok(read.json.permissions.owner);
  assert.ok(read.json.permissions.group);
  assert.equal(stale.status, 409);
  assert.deepEqual(replaced.json, { permissions: null });
});

test('an open viewer receives public progress as soon as it is published, before the final reply', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const scan = await live.session.nextEvent(1);
  await live.session.mailbox.answer(scan.messageId);
  const question = await request(live.port, { method: 'POST', route: '/api/chat', headers: live.viewer, body: {
    scanId: live.session.scanId, revision: 0, candidateIds: [], text: 'Which files can I remove?',
  } });
  const messageId = question.json.id;
  const claim = await live.session.nextEvent(1);
  const current = await request(live.port, { route: '/api/state', headers: live.viewer });
  const atCurrent = `/api/state?after=${current.json.seq}`;
  const arrived = once(live.bridge.server, 'request');
  const waiting = request(live.port, { route: `${atCurrent}&waitMs=900`, headers: live.viewer });
  await arrived;

  // Act
  const immediate = await request(live.port, { route: atCurrent, headers: live.viewer });
  const progress = await request(live.port, { method: 'POST', route: '/agent/progress', headers: live.agent, body: {
    messageId, revision: 0, text: 'Checking the worktree for changes.',
  } });
  const delivered = await waiting;
  const readForFinal = once(live.bridge.server, 'request');
  const waitingForFinal = request(live.port, { route: `/api/state?after=${delivered.json.seq}&waitMs=900`, headers: live.viewer });
  await readForFinal;
  await request(live.port, { method: 'POST', route: '/agent/responses', headers: live.agent, body: {
    messageId, revision: 0, text: 'Keep the uncommitted files.',
  } });
  const final = await waitingForFinal;

  // Assert
  assert.equal(question.status, 201);
  assert.equal(claim.messageId, messageId);
  assert.equal(current.json.stateWait, true);
  assert.deepEqual([immediate.json.stateWait, immediate.json.unchanged], [true, true]);
  assert.equal(progress.status, 200);
  assert.ok(delivered.json.seq > current.json.seq);
  assert.deepEqual(delivered.json.chat.at(-1).updates, ['Checking the worktree for changes.']);
  assert.equal(delivered.json.chat.at(-1).status, 'streaming');
  assert.deepEqual([final.json.chat.at(-1).id, final.json.chat.at(-1).text], [progress.json.id, 'Keep the uncommitted files.']);
});

test('closing one tab or reaching a viewer deadline leaves other tabs and the agent lease alone', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const atCurrent = `/api/state?after=${live.session.seq}`;
  const lastActivity = live.session.lastViewerActivity;
  const agent = live.session.agentStatus();
  const tab = new AbortController();
  const arrived = once(live.bridge.server, 'request');
  const closing = request(live.port, { route: `${atCurrent}&waitMs=1000`, headers: live.viewer, signal: tab.signal });
  await arrived;
  const expired = request(live.port, { route: `${atCurrent}&waitMs=20`, headers: live.viewer });

  // Act
  const closed = assert.rejects(closing, { name: 'AbortError' });
  tab.abort();
  await closed;
  const remaining = await expired;
  const outOfBounds = await request(live.port, { route: `${atCurrent}&waitMs=1001`, headers: live.viewer });

  // Assert
  assert.deepEqual([remaining.status, remaining.json.stateWait, remaining.json.unchanged], [200, true, true]);
  assert.equal(live.session.lastViewerActivity, lastActivity);
  assert.deepEqual(live.session.agentStatus(), agent);
  assert.deepEqual([outOfBounds.status, outOfBounds.json.error.code], [400, 'invalid-field']);
});

test('a failed rescan shows a failed state and the viewer can retry in the next revision', { timeout: 5000 }, async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const initial = await live.session.nextEvent(1);
  await live.session.mailbox.answer(initial.messageId);
  // A directory in the synthetic run occupies the file where revision one needs to write.
  const occupied = path.join(live.session.config.runDir, 'scan-r1.jsonl');
  await fsp.mkdir(occupied);
  const failureLogged = Promise.withResolvers();
  live.session.log = () => failureLogged.resolve();
  const rescan = { method: 'POST', route: '/api/rescan', headers: live.viewer, body: { scanId: live.session.scanId } };

  // Act
  const first = await request(live.port, rescan);
  await failureLogged.promise;
  const failed = await request(live.port, { route: '/api/state', headers: live.viewer });
  await fsp.rmdir(occupied);
  const retry = await request(live.port, rescan);
  const complete = await live.session.nextEvent(1000);
  const final = await request(live.port, { route: '/api/state', headers: live.viewer });

  // Assert
  assert.deepEqual([first.status, first.json.revision, failed.json.phase], [202, 1, 'failed']);
  assert.deepEqual([retry.status, retry.json.revision, complete.kind], [202, 2, 'scan-complete']);
  assert.deepEqual([final.json.revision, final.json.phase], [2, 'complete']);
});

test('retrying a chat choice concurrently creates only one message and closes the question', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const { scanId } = live.session;
  const messageId = randomUUID();
  live.session.hostChat({ scanId, revision: 0, messageId, text: 'What is in this folder?' });
  const question = await live.session.respond({ messageId, revision: 0, text: 'Do you need its current contents?', replyOptions: ['Keep it', 'Review removal'] });
  const body = { scanId, revision: 0, requestId: randomUUID(), questionId: question.id, optionIndex: 1 };
  const choice = { route: '/api/chat-choice', method: 'POST', headers: live.viewer };

  // Act
  const submissions = await Promise.all([
    request(live.port, { ...choice, body }),
    request(live.port, { ...choice, body }),
  ]);
  const changed = await request(live.port, { ...choice, body: { ...body, optionIndex: 0 } });
  const { json: state } = await request(live.port, { route: '/api/state', headers: live.viewer });

  // Assert
  assert.deepEqual(submissions.map(response => [response.status, response.json.id]), [[201, body.requestId], [201, body.requestId]]);
  assert.deepEqual([changed.status, changed.json.error.code], [409, 'message-conflict']);
  assert.equal(state.outstandingQuestionId, null);
  assert.deepEqual(state.chat.filter(message => message.replyTo === question.id).map(message => [message.text, message.delivery]), [
    ['Review removal', 'queued'],
  ]);
});

test('public updates stream into one reply and a completed answer survives late progress', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const scan = await live.session.nextEvent(1);
  await live.session.mailbox.answer(scan.messageId);
  const candidateId = idFor(live.session, path.join(live.fx.project, '.next'));
  const claimed = [];
  const resolved = [];
  live.session.onChatClaim = identity => claimed.push(identity);
  live.session.onChatResolved = messageId => resolved.push(messageId);
  const ask = await request(live.port, { route: '/api/chat', method: 'POST', headers: live.viewer, body: {
    scanId: live.session.scanId, revision: 0, candidateIds: [candidateId], text: 'What created this?',
  } });
  const messageId = ask.json.id;
  const publish = (update, headers = live.agent) => request(live.port, { route: '/agent/progress', method: 'POST', headers, body: { messageId, revision: 0, ...update } });
  const getState = async () => (await request(live.port, { route: '/api/state', headers: live.viewer })).json;
  const unclaimed = await publish({ text: 'Checking Git.' });
  const event = await live.session.nextEvent(1);
  const updateId = randomUUID();

  // Act
  const first = await publish({ text: 'Checking Git.', updateId, delivery: event.delivery });
  const duplicate = await publish({ text: 'Checking Git.', updateId });
  const part = await publish({ streamId: 'item/findings', sequence: 1, text: 'The folder is' });
  const partialState = await getState();
  const newer = await publish({ streamId: 'item/findings', sequence: 3, text: 'The folder is generated' });
  const old = await publish({ streamId: 'item/findings', sequence: 2, text: 'The folder is gen' });
  const progressedState = await getState();
  const final = await request(live.port, { route: '/agent/responses', method: 'POST', headers: live.agent, body: {
    messageId, revision: 0, text: 'The folder is generated by Next.js.',
  } });
  const late = await publish({ streamId: 'item/findings', sequence: 4, text: 'The folder is generated by' });
  const rejected = await publish({ text: 'Viewer text' }, live.viewer);
  const { chat, chatCandidates } = await getState();

  // Assert
  assert.deepEqual([unclaimed.status, unclaimed.json.error.code], [409, 'not-delivered']);
  assert.deepEqual(claimed, [{ messageId, revision: 0, delivery: 1 }]);
  assert.deepEqual(resolved, [messageId]);
  assert.equal(partialState.chat[0].delivery, 'claimed');
  assert.deepEqual(partialState.chat[1].updates, ['Checking Git.', 'The folder is']);
  assert.equal(partialState.chat[1].status, 'streaming');
  assert.deepEqual(progressedState.chat[1].updates, ['Checking Git.', 'The folder is generated']);
  assert.deepEqual([duplicate, part, newer, old, final, late].map(response => response.json.id), Array(6).fill(first.json.id));
  assert.deepEqual([duplicate.json.duplicate, old.json.duplicate, final.json.duplicate, late.json.duplicate], [true, true, false, true]);
  assert.deepEqual(chat.map(message => [message.role, message.status, message.text]), [
    ['user', 'answered', 'What created this?'],
    ['agent', 'answered', 'The folder is generated by Next.js.'],
  ]);
  assert.deepEqual(chatCandidates.map(candidate => candidate.id), [candidateId]);
  assert.equal(rejected.status, 403);
});

test('a stale Add to cleanup click preserves a newer Keep until the user changes that choice', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const folder = path.join(live.fx.home, 'Movies/old-demo');
  const candidateId = idFor(live.session, folder);
  await live.session.assess({ scanId: live.session.scanId, revision: 0, assessments: [reviewAssessment(candidateId)] });
  const choose = (choice, ifDecision) => request(live.port, {
    method: 'POST', route: `/api/decisions?ifDecision=${ifDecision}`, headers: live.viewer,
    body: { candidateId, revision: 0, choice },
  });

  // Act
  await choose('keep', 'none');
  const stale = await choose('trash', 'none');
  const atKeep = (await request(live.port, { route: '/api/state', headers: live.viewer })).json;
  const fromKeep = await choose('trash', 'keep');
  const retry = await choose('trash', 'keep');
  await request(live.port, {
    method: 'POST', route: '/api/selection', headers: live.viewer,
    body: { scanId: live.session.scanId, revision: 0, candidateIds: [candidateId], selected: false },
  });
  const afterRemoval = await choose('trash', 'keep');
  const removedState = (await request(live.port, { route: '/api/state', headers: live.viewer })).json;

  // Assert
  const kept = atKeep.candidates.find(candidate => candidate.id === candidateId);
  assert.deepEqual([stale.status, stale.json.error?.code, kept.decision, kept.selected], [409, 'stale-decision', 'keep', false]);
  assert.deepEqual([fromKeep.status, fromKeep.json.selected, retry.status, retry.json.selected], [200, true, 200, true]);
  assert.deepEqual([afterRemoval.status, afterRemoval.json.error?.code, removedState.candidates.find(candidate => candidate.id === candidateId).selected], [409, 'stale-decision', false]);
  assert.deepEqual(await fsp.readdir(folder), ['take-1.mov']);
});

test('a rescan keeps earlier public updates readable and retires their live reply', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const { scanId } = live.session;
  const messageId = randomUUID();
  const host = await request(live.port, { route: '/agent/host-chat', method: 'POST', headers: live.agent, body: {
    scanId, revision: 0, messageId, text: 'What uses the folder?',
  } });
  const update = { route: '/agent/progress', method: 'POST', headers: live.agent };
  const first = await request(live.port, { ...update, body: { messageId, revision: 0, text: 'Checking for open files.' } });

  // Act
  await live.session.startScan();
  const rejected = await request(live.port, { ...update, body: { messageId, revision: 0, text: 'No open files.' } });
  const { json: { chat, chatCandidates } } = await request(live.port, { route: '/api/state', headers: live.viewer });

  // Assert
  assert.equal(host.status, 200);
  assert.deepEqual([rejected.status, rejected.json.error.code], [409, 'stale-revision']);
  assert.equal(chat[1].id, first.json.id);
  assert.deepEqual(chat.map(message => message.stale), [true, true]);
  assert.deepEqual(chat[1].updates, ['Checking for open files.']);
  assert.deepEqual(chatCandidates, []);
});

test('new investigation and resume endpoints retain role boundaries and polling cannot prevent a pause', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(async () => { await live.session.pauseReport; await live.close(); });
  const scan = await live.session.nextEvent(1);
  await live.session.mailbox.answer(scan.messageId);
  const id = idFor(live.session, path.join(live.fx.project, '.next'));
  // Act
  const page = await request(live.port, { route: '/agent/candidates?revision=0&limit=1', headers: live.agent });
  const omitted = await request(live.port, { route: '/agent/candidates', headers: live.agent });
  const probe = await request(live.port, { route: '/agent/probe', method: 'POST', headers: live.agent, body: { candidateId: id, revision: 0 } });
  const foreign = await request(live.port, { route: '/api/resume', method: 'POST', headers: { ...live.viewer, Origin: 'https://evil.example' }, body: {} });
  live.session.lastViewerActivity = Date.now() - 181_000;
  await request(live.port, { route: '/api/state', headers: live.viewer });
  live.session.tick();
  const paused = await request(live.port, { route: '/agent/next?timeout=1', headers: live.agent });
  const resumed = await request(live.port, { route: '/api/resume', method: 'POST', headers: live.viewer, body: {} });
  // Assert
  assert.deepEqual([page.status, page.json.items.length, omitted.status, probe.status, foreign.status], [200, 1, 400, 200, 403]);
  assert.equal(paused.json.type, 'session-paused');
  assert.equal(resumed.json.resumed, true);
  assert.equal(live.session.paused, false);
  assert.equal(live.session.agentStatus().connected, false);
});

// protects: agent and viewer roles differ | fails_when: the agent credential can confirm or the viewer can assess | no_claim: compromised same-user process
test('the agent credential cannot use viewer endpoints and the viewer cannot submit assessments', async () => {
  // Arrange
  const live = await liveBridge();
  // Act
  const agentConfirms = await request(live.port, { method: 'POST', route: '/api/plans/11111111-1111-4111-8111-111111111111/confirm', headers: { ...live.agent, Origin: live.origin }, body: { manifestHash: 'x', nonce: 'y' } });
  const viewerAssesses = await request(live.port, { method: 'POST', route: '/agent/assessments', headers: { Authorization: live.viewer.Authorization, 'Content-Type': 'application/json' }, body: { scanId: live.session.scanId, revision: 0, assessments: [] } });
  // Assert
  assert.deepEqual([agentConfirms.status, agentConfirms.json.error.code], [403, 'wrong-role']);
  assert.deepEqual([viewerAssesses.status, viewerAssesses.json.error.code], [403, 'wrong-role']);
  await live.close();
});

// protects: the local API resists other origins | fails_when: a wrong Host, Origin or token can read or mutate | no_claim: same-user malware
test('wrong Host, foreign or null Origin, reused bootstrap token and missing credentials are rejected', async () => {
  // Arrange
  const live = await liveBridge();
  const chat = { scanId: live.session.scanId, candidateIds: [], text: 'hello' };
  // Act
  const results = await Promise.all([
    request(live.port, { route: '/api/state', headers: { ...live.viewer, Host: `localhost:${live.port}` } }),
    request(live.port, { method: 'POST', route: '/api/chat', headers: { ...live.viewer, Origin: 'https://evil.example' }, body: chat }),
    request(live.port, { method: 'POST', route: '/api/chat', headers: { ...live.viewer, Origin: 'null' }, body: chat }),
    request(live.port, { method: 'POST', route: '/api/chat', headers: { Authorization: live.viewer.Authorization, 'Content-Type': 'application/json' }, body: chat }),
    request(live.port, { method: 'POST', route: '/api/session', headers: { 'Content-Type': 'application/json', Origin: live.origin }, body: { token: live.token } }),
    request(live.port, { route: '/api/state' }),
    request(live.port, { route: '/agent/status', headers: { ...live.agent, Origin: live.origin } }),
  ]);
  // Assert
  assert.deepEqual(results.map((result) => [result.status, result.json.error.code]), [
    [403, 'bad-host'], [403, 'bad-origin'], [403, 'bad-origin'], [403, 'origin-required'], [401, 'session-expired'], [401, 'no-session'], [403, 'bad-origin'],
  ]);
  assert.equal(results.some((result) => /CORS|access-control/i.test(JSON.stringify(result.headers))), false);
  assert.equal(live.session.chat.length, 0);
  await live.close();
});

test('each fresh link opens the same paused run once and leaves existing viewers and unused links valid', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  live.session.paused = true;
  const issue = () => request(live.port, { route: '/agent/viewer-link', method: 'POST', headers: live.agent, body: {} });
  const redeem = token => request(live.port, {
    route: '/api/session', method: 'POST', headers: { Origin: live.origin, 'Content-Type': 'application/json' }, body: { token },
  });
  const touchAgent = t.mock.method(live.session, 'touchAgent');

  // Act
  const first = await issue();
  const second = await issue();
  assert.deepEqual([first.status, second.status], [201, 201]);
  const links = [first, second].map(result => new URL(result.json.viewerUrl));
  const tokens = links.map(url => new URLSearchParams(url.hash.slice(1)).get('t'));
  const [left, right] = await Promise.all(tokens.map(redeem));
  const reuse = await redeem(tokens[0]);
  const after = await Promise.all([live.viewer.Authorization, 'Bearer ' + left.json.viewerToken, 'Bearer ' + right.json.viewerToken]
    .map(Authorization => request(live.port, { route: '/api/state', headers: { Authorization } })));

  // Assert
  assert.deepEqual([left.status, right.status, reuse.status], [200, 200, 401]);
  assert.deepEqual(links.map(url => [url.origin, url.pathname, url.search]), [[live.origin, '/', ''], [live.origin, '/', '']]);
  assert.ok(tokens.every(token => token && ![live.bridge.agentToken, live.token, live.viewer.Authorization.slice(7)].includes(token)));
  assert.ok(tokens[0] !== tokens[1], 'Each issuance adds a fresh link');
  assert.ok(left.json.viewerToken !== right.json.viewerToken, 'Each redemption starts a separate viewer');
  assert.deepEqual(after.map(result => [result.status, result.json.scanId, result.json.paused]), Array(3).fill([200, live.session.scanId, true]));
  assert.equal(touchAgent.mock.callCount(), 0);
});

test('the fresh link endpoint rejects viewer credentials, browser requests and foreign Host headers', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const issue = headers => request(live.port, { route: '/agent/viewer-link', method: 'POST', headers, body: {} });
  const contentType = { 'Content-Type': 'application/json' };

  // Act
  const requests = await Promise.all([
    issue(contentType),
    issue({ ...contentType, Authorization: live.viewer.Authorization }),
    issue({ ...live.agent, Origin: live.origin }),
    issue({ ...live.agent, 'Sec-Fetch-Site': 'same-origin' }),
    issue({ ...live.agent, Host: `localhost:${live.port}` }),
  ]);

  // Assert
  assert.deepEqual(requests.map(result => [result.status, result.json.error.code]), [
    [401, 'no-session'], [403, 'wrong-role'], [403, 'bad-origin'], [403, 'bad-origin'], [403, 'bad-host'],
  ]);
  assert.ok(requests.every(result => !('viewerUrl' in result.json)));
});

test('a new link expires while an already opened viewer keeps access', async (t) => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const issued = await request(live.port, { route: '/agent/viewer-link', method: 'POST', headers: live.agent, body: {} });
  assert.equal(issued.status, 201);
  const token = new URL(issued.json.viewerUrl).hash.slice(3);

  // Act
  now += 5 * 60_000;
  const expired = await request(live.port, { route: '/api/session', method: 'POST', headers: { Origin: live.origin, 'Content-Type': 'application/json' }, body: { token } });
  const open = await request(live.port, { route: '/api/state', headers: live.viewer });

  // Assert
  assert.deepEqual([expired.status, expired.json.error.code, open.status], [401, 'session-expired', 200]);
});

// protects: browser actions take only declared fields and bounded bodies | fails_when: a path/command field, wrong type or huge body is accepted | no_claim: every parser bug
test('unknown fields, non-JSON bodies and oversized bodies are rejected with stable codes', async () => {
  // Arrange
  const live = await liveBridge();
  const base = { scanId: live.session.scanId, revision: 0, candidateIds: [] };
  // Act
  const unknownField = await request(live.port, { method: 'POST', route: '/api/plans', headers: live.viewer, body: { ...base, path: '/Users/me' } });
  const wrongType = await request(live.port, { method: 'POST', route: '/api/chat', headers: { ...live.viewer, 'Content-Type': 'text/plain' }, body: 'hi' });
  const tooLarge = await request(live.port, { method: 'POST', route: '/api/chat', headers: live.viewer, body: { scanId: live.session.scanId, candidateIds: [], text: 'x'.repeat(70 * 1024) } });
  const agentCommand = await request(live.port, { method: 'POST', route: '/agent/assessments', headers: live.agent, body: { scanId: live.session.scanId, revision: 0, assessments: [{ candidateId: idFor(live.session, live.fx.project), risk: 'safe', purpose: 'x', reason: 'x', consequences: [], evidence: [], recipe: 'npm-cache', argv: ['rm', '-rf', '/'] }] } });
  // Assert
  assert.deepEqual([unknownField.status, unknownField.json.error.code], [400, 'unknown-field']);
  assert.deepEqual([wrongType.status, wrongType.json.error.code], [415, 'unsupported-media-type']);
  assert.deepEqual([tooLarge.status, tooLarge.json.error.code], [413, 'payload-too-large']);
  assert.deepEqual([agentCommand.status, agentCommand.json.error.code], [400, 'unknown-field']);
  await live.close();
});

// protects: the viewer is served with a strict CSP | fails_when: inline script or foreign connections are allowed | no_claim: browser CSP bugs
test('the viewer page is served with a self-only content security policy and no-store caching', async () => {
  // Arrange
  const live = await liveBridge();
  // Act
  const page = await request(live.port, { route: '/' });
  // Assert
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /default-src 'none'; script-src 'self'; style-src 'self'/);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal(page.text.includes(live.bridge.agentToken), false);
  await live.close();
});

// protects: the same mailbox carries a question and its answer | fails_when: a reply reaches the wrong candidate or session | no_claim: any provider beyond the fixture
test('a viewer question reaches the agent with its candidate path and the reply appears in the same session', async () => {
  // Arrange
  const live = await liveBridge();
  const target = path.join(live.fx.project, '.next');
  const candidateId = idFor(live.session, target);
  await request(live.port, { route: '/agent/next?timeout=1', headers: live.agent });
  // Act
  const asked = await request(live.port, { method: 'POST', route: '/api/chat', headers: live.viewer, body: { scanId: live.session.scanId, candidateIds: [candidateId], text: 'Can I delete this?' } });
  const event = await request(live.port, { route: '/agent/next?timeout=2', headers: live.agent });
  const reply = await request(live.port, { method: 'POST', route: '/agent/responses', headers: live.agent, body: { messageId: event.json.messageId, revision: 0, text: 'It is Next.js build output.', candidateIds: [candidateId] } });
  const state = await request(live.port, { route: '/api/state?after=-1', headers: live.viewer });
  // Assert
  assert.equal(event.json.messageId, asked.json.id);
  assert.deepEqual(event.json.payload.candidates.map((candidate) => candidate.path), [target]);
  assert.equal(reply.json.duplicate, false);
  assert.deepEqual(state.json.chat.map((message) => [message.role, message.text, message.candidateIds]), [['user', 'Can I delete this?', [candidateId]], ['agent', 'It is Next.js build output.', [candidateId]]]);
  await live.close();
});

// protects: an assess and a reply can both answer one message | fails_when: a reply after assess is dropped as a duplicate | no_claim: answer ordering guarantees
test('an assess that answers a chat does not swallow the following text reply', async () => {
  // Arrange
  const live = await liveBridge();
  const target = path.join(live.fx.project, '.next');
  const candidateId = idFor(live.session, target);
  await request(live.port, { route: '/agent/next?timeout=1', headers: live.agent });
  await request(live.port, { method: 'POST', route: '/api/chat', headers: live.viewer, body: { scanId: live.session.scanId, candidateIds: [candidateId], text: 'Delete this?' } });
  const event = await request(live.port, { route: '/agent/next?timeout=2', headers: live.agent });
  // Act
  const assessed = await request(live.port, { method: 'POST', route: '/agent/assessments', headers: live.agent, body: { scanId: live.session.scanId, revision: 0, messageId: event.json.messageId, assessments: [{ candidateId, risk: 'review', purpose: 'build output', reason: 'not git-ignored here', consequences: [], evidence: [], recipe: 'trash', question: 'Trash it?' }] } });
  const reply = await request(live.port, { method: 'POST', route: '/agent/responses', headers: live.agent, body: { messageId: event.json.messageId, revision: 0, text: 'It is build output.', candidateIds: [candidateId] } });
  const second = await request(live.port, { method: 'POST', route: '/agent/responses', headers: live.agent, body: { messageId: event.json.messageId, revision: 0, text: 'again' } });
  const state = await request(live.port, { route: '/api/state?after=-1', headers: live.viewer });
  // Assert
  assert.equal(assessed.status, 200);
  assert.deepEqual([reply.json.duplicate, second.json.duplicate], [false, true]);
  assert.deepEqual(state.json.chat.map((message) => [message.role, message.text]), [['user', 'Delete this?'], ['agent', 'It is build output.']]);
  await live.close();
});

// protects: reconnecting causes no duplicates | fails_when: a leased message gets a new ID or a repeated reply shows twice | no_claim: host auto-resume
test('an expired lease redelivers the same message ID and a repeated answer is ignored', async () => {
  // Arrange
  let clock = 1_000;
  const fx = await makeFixture();
  const box = new Mailbox({ file: path.join(fx.base, 'mailbox.jsonl'), leaseMs: 60_000, now: () => clock });
  const posted = await box.post('chat', { text: 'hi' });
  const first = await box.next(10);
  // Act
  const whileLeased = await box.next(10);
  clock += 60_001;
  const again = await box.next(10);
  const answers = [await box.answer(posted.id), await box.answer(posted.id)];
  const afterAnswer = await box.next(10);
  // Assert
  assert.deepEqual([first.messageId, first.delivery], [posted.id, 1]);
  assert.equal(whileLeased, null);
  assert.deepEqual([again.messageId, again.delivery, again.redelivered], [posted.id, 2, true]);
  assert.deepEqual(answers, ['ok', 'duplicate']);
  assert.equal(afterAnswer, null);
  await fx.cleanup();
});

// protects: big events survive the agent's output limit | fails_when: a scan brief arrives truncated or the spill file is unreadable | no_claim: output-limit internals
test('a payload over the small-body limit spills to a file the event points at', async () => {
  // Arrange
  const fx = await makeFixture();
  const box = new Mailbox({ file: path.join(fx.base, 'mailbox.jsonl'), spillDir: path.join(fx.base, 'events') });
  // Act
  await box.post('chat', { text: 'hi' });
  await box.post('scan-complete', { candidates: 'x'.repeat(70 * 1024) });
  const small = await box.next(10);
  const big = await box.next(10);
  // Assert
  assert.equal(small.payload.text, 'hi');
  assert.equal(big.payload.spilled, true);
  assert.equal(big.payload.payloadBytes > 64 * 1024, true);
  assert.equal(JSON.parse(await fsp.readFile(big.payload.payloadFile, 'utf8')).candidates.length, 70 * 1024);
  const stat = await fsp.stat(big.payload.payloadFile);
  assert.equal(stat.mode & 0o777, 0o600);
  await fx.cleanup();
});

// protects: a stale agent is shown as disconnected | fails_when: an expired lease still reads as connected | no_claim: viewer polling latency
test('the agent shows as disconnected once its lease expires', async () => {
  // Arrange
  const fx = await makeFixture();
  const session = await newSession(fx);
  const connected = session.agentStatus().connected;
  // Act
  session.agent.leaseUntil = Date.now() - 1;
  session.tick();
  // Assert
  assert.deepEqual([connected, session.agentStatus().connected, session.agentStatus().everConnected], [true, false, true]);
  clearInterval(session.timer);
  await fx.cleanup();
});

test('host questions retain their attached paths after detach, and retrying creates one exchange', async t => {
  // Arrange
  const fx = await makeFixture();
  const session = await newSession(fx);
  t.after(async () => { clearInterval(session.timer); await fx.cleanup(); });
  await session.startScan();
  const scan = await session.nextEvent(1);
  await session.mailbox.answer(scan.messageId);
  const id = idFor(session, fx.project);
  const identity = { scanId: session.scanId, revision: 0 };
  await session.editChatContext({ ...identity, action: 'add', candidateId: id });
  const ask = { ...identity, messageId: '55555555-5555-4555-8555-555555555555', text: 'Should I keep this project?' };
  // Act
  const saved = session.hostChat(ask);
  await session.editChatContext({ ...identity, action: 'remove', candidateId: id });
  const retried = session.hostChat(ask);
  const answer = { messageId: ask.messageId, revision: 0, text: 'Keep the project.' };
  await session.respond(answer);
  await session.respond(answer);
  // Assert
  assert.equal(saved.context[0].path, fx.project);
  assert.deepEqual(session.agentSummary().chatContext, []);
  assert.deepEqual(retried.context, saved.context);
  assert.deepEqual(session.getState().chat.map(m => [m.role, m.text]), [['user', 'Should I keep this project?'], ['agent', 'Keep the project.']]);
  assert.equal(session.getState().chat[0].context[0].path, fx.project);
  assert.throws(() => session.hostChat({ ...ask, text: 'different' }), { code: 'message-conflict' });
  await assert.rejects(session.editChatContext({ ...identity, revision: 7, action: 'add', candidateId: id }), { code: 'stale-revision' });
});

test('host replies and viewer free text close the question they answer, and prompt retries preserve the original choices', async t => {
  // Arrange
  const live = await liveBridge();
  t.after(live.close);
  const identity = { scanId: live.session.scanId, revision: 0 };
  const firstHostMessage = '55555555-5555-4555-8555-555555555551';
  const hostReply = '55555555-5555-4555-8555-555555555552';
  const scan = await live.session.nextEvent(1);
  const hostAsk = { ...identity, messageId: firstHostMessage, text: 'How much space?' };
  const asAgent = (route, body) => request(live.port, { route, method: 'POST', headers: live.agent, body });
  const asViewer = (route, body) => request(live.port, { route, method: 'POST', headers: live.viewer, body });
  await asAgent('/agent/host-chat', hostAsk);
  const firstPrompt = { messageId: scan.messageId, revision: 0, text: 'Start with the large folders?', replyOptions: ['Yes', 'Later'] };

  // Act
  const invalid = await asAgent('/agent/responses', { ...firstPrompt, replyOptions: ['Yes', 'Yes'] });
  const [first, retry] = await Promise.all([asAgent('/agent/responses', firstPrompt), asAgent('/agent/responses', firstPrompt)]);
  const current = await asAgent('/agent/responses', { messageId: firstHostMessage, revision: 0, text: 'Which folder should I examine?', expectsReply: true });
  const stale = await asViewer('/api/chat-choice', { ...identity, questionId: first.json.id, optionIndex: 0 });
  const hostBody = { ...identity, questionId: current.json.id, messageId: hostReply, text: 'The project folder.' };
  const mirrored = await asAgent('/agent/host-chat', hostBody);
  const mirroredRetry = await asAgent('/agent/host-chat', hostBody);
  const next = await asAgent('/agent/responses', { messageId: hostReply, revision: 0, text: 'Which project?', expectsReply: true });
  const typed = await asViewer('/api/chat', { ...identity, questionId: next.json.id, candidateIds: [], text: 'The shop project.' });
  const state = live.session.getState();

  // Assert
  assert.deepEqual([invalid.status, invalid.json.error.code], [400, 'invalid-field']);
  assert.equal(retry.json.id, first.json.id);
  assert.equal([first.json.duplicate, retry.json.duplicate].filter(Boolean).length, 1);
  assert.deepEqual([stale.status, stale.json.error.code], [409, 'stale-question']);
  assert.deepEqual([mirrored.status, mirroredRetry.json.id, mirroredRetry.json.duplicate], [200, hostReply, true]);
  assert.equal(typed.status, 201);
  assert.equal(state.outstandingQuestionId, null);
  assert.deepEqual(state.chat.filter(message => message.role === 'user' && message.replyTo).map(({ replyTo, text }) => [replyTo, text]), [
    [current.json.id, 'The project folder.'], [next.json.id, 'The shop project.'],
  ]);
  assert.equal(state.chat.find(message => message.id === firstHostMessage).status, 'answered');
  assert.equal(state.chat.find(message => message.id === typed.json.id).status, 'pending');
});

test('an active question waits while the lease is live and rejects choices when paused or ended', async t => {
  // Arrange
  const live = await liveBridge();
  t.after(async () => { await live.session.pauseReport; await live.close(); });
  const identity = { scanId: live.session.scanId, revision: 0 };
  const scan = await live.session.nextEvent(1);
  const idleSince = Date.now() - 181_000;
  live.session.lastViewerActivity = idleSince;
  const prompt = await live.session.respond({ messageId: scan.messageId, revision: 0, text: 'Continue?', expectsReply: true, replyOptions: ['Continue'] });
  const refreshedAt = live.session.lastViewerActivity;

  // Act
  live.session.lastViewerActivity = idleSince;
  live.session.tick();
  const waiting = live.session.getState();
  live.session.lastViewerActivity = refreshedAt;
  live.session.agent.leaseUntil = Date.now() - 1;
  live.session.tick();
  const disconnected = live.session.getState();
  live.session.lastViewerActivity = idleSince;
  live.session.tick();
  const choice = { method: 'POST', route: '/api/chat-choice', headers: live.viewer, body: { ...identity, questionId: prompt.id, optionIndex: 0 } };
  const paused = await request(live.port, choice);
  await live.session.pauseReport;
  await live.session.end();
  const ended = await request(live.port, choice);

  // Assert
  assert.ok(refreshedAt > idleSince);
  assert.deepEqual([waiting.paused, waiting.agent.connected, waiting.outstandingQuestionId], [false, true, prompt.id]);
  assert.deepEqual([disconnected.paused, disconnected.agent.connected], [false, false]);
  assert.deepEqual([paused.status, paused.json.error.code], [409, 'session-paused']);
  assert.deepEqual([ended.status, ended.json.error.code], [409, 'session-ended']);
});
