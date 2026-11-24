import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startBridge } from '../scripts/lib/bridge.mjs';
import { makeFixture, newSession } from './helpers.mjs';

const assetsDir = fileURLToPath(new URL('../assets', import.meta.url));

/** Run the real local HTTP API with a deterministic relay and delivery clock. */
async function liveBrowser(t, wake = async () => {}) {
  const fx = await makeFixture();
  t.after(fx.cleanup);
  let clock = Date.now();
  const calls = { wake: 0, check: 0, close: 0 };
  const session = await newSession(fx, {
    browserRelay: {
      check: async () => { calls.check += 1; return true; },
      wake: () => { calls.wake += 1; return wake(); },
      close: () => { calls.close += 1; },
    },
    browserConnectionTiming: { now: () => clock, dispatchGraceMs: 10, consumerTimeoutMs: 40 },
  });
  clearInterval(session.timer);
  session.mailbox.now = () => clock;
  await session.startScan();
  const bridge = await startBridge(session, { assetsDir });
  t.after(() => new Promise(resolve => {
    session.browserConnection.close();
    session.mailbox.close();
    bridge.server.closeAllConnections();
    bridge.server.close(resolve);
  }));
  const request = async (route, headers, body, signal) => {
    const response = await fetch(bridge.origin + route, { method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body), signal });
    return { status: response.status, body: await response.json() };
  };
  const json = { 'Content-Type': 'application/json' };
  const login = await request('/api/session', { ...json, Origin: bridge.origin }, { token: new URL(bridge.viewerUrl).hash.slice(3) });
  assert.equal(login.status, 200);
  const viewer = (route, body) => request(route, { ...json, Origin: bridge.origin, Authorization: `Bearer ${login.body.viewerToken}` }, body);
  const agent = (route, body, signal) => request(route, { ...json, Authorization: `Bearer ${bridge.agentToken}` }, body, signal);
  const advance = async ms => { clock += ms; session.tick(); await Promise.resolve(); };
  const next = async () => (await agent('/agent/next?timeout=1')).body;
  const respond = event => agent('/agent/responses', { messageId: event.messageId, revision: session.revision, text: 'Acknowledged.' });
  const ask = text => viewer('/api/chat', { scanId: session.scanId, revision: session.revision, candidateIds: [], text });
  const state = async () => (await viewer('/api/state')).body;
  return { session, calls, viewer, agent, advance, next, respond, ask, state };
}

async function waitForConsumer(live, consumer) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if ((await live.state()).agent.connection.consumer === consumer) return;
    await delay(2);
  }
  assert.equal((await live.state()).agent.connection.consumer, consumer);
}

test('passive pings cannot acknowledge a wake and browser retry keeps the original queued chat', async t => {
  // Arrange
  const live = await liveBrowser(t);
  await live.advance(50);
  assert.equal(live.calls.wake, 0);
  await live.respond(await live.next());
  const baseline = (await live.state()).agent.connection.lastConsumerAt;

  // Act
  await live.agent('/agent/status');
  await live.agent('/agent/heartbeat', { passive: true });
  const asked = await live.ask('Can I review this from the map?');
  await live.viewer('/api/reconnect', {});
  await live.advance(10);
  const waking = await live.state();
  const unchanged = await live.viewer(`/api/state?after=${waking.seq}`);
  await live.viewer('/api/reconnect', {});
  await live.agent('/agent/status');
  await live.agent('/agent/heartbeat', { passive: true });
  await live.advance(40);
  const unconfirmed = await live.state();
  await Promise.all([live.viewer('/api/reconnect', {}), live.viewer('/api/reconnect', {})]);
  await live.advance(10);
  const delivered = await live.next();
  const claimed = await live.state();

  // Assert
  assert.equal(live.calls.check, 1);
  assert.equal(live.calls.wake, 2);
  assert.deepEqual([waking.agent.connection.relay, waking.agent.connection.consumer, waking.agent.connection.lastConsumerAt], ['waking', 'idle', baseline]);
  assert.equal(unchanged.body.unchanged, true);
  assert.deepEqual(unchanged.body.agent.connection, waking.agent.connection);
  assert.equal(unconfirmed.agent.connection.relay, 'unconfirmed');
  assert.equal(unconfirmed.chat.find(message => message.id === asked.body.id).delivery, 'queued');
  assert.equal(delivered.messageId, asked.body.id);
  assert.deepEqual([claimed.agent.connection.relay, claimed.agent.connection.consumer, claimed.chat.find(message => message.id === asked.body.id).delivery], ['available', 'working', 'claimed']);
  assert.deepEqual(claimed.chat.filter(message => message.role === 'user').map(({ id, text }) => [id, text]), [[asked.body.id, 'Can I review this from the map?']]);
});

test('a real long poll receives browser chat without a wake and an active heartbeat keeps claimed work visible', async t => {
  // Arrange
  const live = await liveBrowser(t);
  await live.respond(await live.next());
  const listening = live.agent('/agent/next?timeout=10');
  await waitForConsumer(live, 'listening');

  // Act
  const first = await live.ask('First message');
  const consumed = await listening;
  await live.advance(50_000);
  await live.agent('/agent/heartbeat', {});
  const second = await live.ask('Second message');
  await live.advance(20_000);
  const busy = await live.state();
  await live.respond(consumed.body);
  const next = await live.next();
  await live.respond(next);
  const controller = new AbortController();
  const abandoned = live.agent('/agent/next?timeout=10', undefined, controller.signal).catch(error => error.name);
  await waitForConsumer(live, 'listening');
  controller.abort();
  await waitForConsumer(live, 'idle');
  await live.advance(10);

  // Assert
  assert.equal(await abandoned, 'AbortError');
  assert.equal(consumed.body.messageId, first.body.id);
  assert.equal(next.messageId, second.body.id);
  assert.equal(busy.agent.connection.consumer, 'working');
  assert.deepEqual(busy.chat.filter(entry => entry.role === 'user').map(entry => entry.delivery), ['claimed', 'queued']);
  assert.equal(live.calls.wake, 0);
});

test('uncertain dispatch waits for late delivery and stops attempting after the viewer ends', async t => {
  // Arrange
  const live = await liveBrowser(t, async () => { throw Object.assign(new Error('Result uncertain'), { code: 'wake-unconfirmed' }); });
  await live.respond(await live.next());
  const asked = await live.ask('Message with a delayed host');

  // Act
  await live.advance(10);
  await live.viewer('/api/reconnect', {});
  await live.advance(39);
  const before = await live.state();
  await live.advance(2);
  const unconfirmed = await live.state();
  const late = await live.next();
  const recovered = await live.state();
  await live.respond(late);
  const ended = await live.viewer('/api/end', {});
  const forbidden = await live.viewer('/api/reconnect', {});
  const terminal = await live.next();
  await live.session.stop();
  await live.advance(500);

  // Assert
  assert.equal(before.agent.connection.relay, 'waking');
  assert.equal(unconfirmed.agent.connection.relay, 'unconfirmed');
  assert.equal(late.messageId, asked.body.id);
  assert.equal(recovered.agent.connection.relay, 'available');
  assert.equal(ended.body.ended, true);
  assert.deepEqual([forbidden.status, forbidden.body.error.code], [409, 'session-ended']);
  assert.equal(terminal.kind, 'session-ended');
  assert.equal(live.calls.wake, 1);
  assert.equal(live.calls.close, 1);
});

test('a rejected wake reports failure while the original message stays queued', async t => {
  // Arrange
  const live = await liveBrowser(t, async () => { throw new Error('Host refused the dispatch'); });
  await live.respond(await live.next());
  const asked = await live.ask('Keep the original message');

  // Act
  await live.advance(10);
  const failed = await live.state();
  await live.advance(500);

  // Assert
  assert.equal(failed.agent.connection.relay, 'failed');
  assert.equal(failed.chat.find(message => message.id === asked.body.id).delivery, 'queued');
  assert.equal(live.calls.wake, 1);
});

test('a paused browser can reconnect without sending a user message, and stop disposes an in-flight relay', async t => {
  // Arrange
  let finishWake;
  const live = await liveBrowser(t, () => new Promise(resolve => { finishWake = resolve; }));
  await live.respond(await live.next());
  live.session.lastViewerActivity = Date.now() - 181_000;
  await live.advance(0);
  await live.session.pauseReport;

  // Act
  const paused = await live.state();
  const reconnection = await live.viewer('/api/reconnect', {});
  await live.advance(10);
  const resumed = await live.state();
  await live.session.stop();
  const stopped = await live.state();
  finishWake();
  await live.advance(500);
  const settled = await live.state();

  // Assert
  assert.equal(paused.paused, true);
  assert.deepEqual([reconnection.body.ok, reconnection.body.resumed, resumed.paused], [true, true, false]);
  assert.equal(resumed.agent.connection.relay, 'waking');
  assert.equal(resumed.chat.filter(message => message.role === 'user').length, 0);
  assert.deepEqual(settled.agent.connection, stopped.agent.connection);
  assert.equal(settled.ended, true);
  assert.deepEqual(live.calls, { check: 1, wake: 1, close: 1 });
});

test('an unanswered browser question can still be answered after the host lease and idle window expire', async t => {
  // Arrange
  const live = await liveBrowser(t);
  const scan = await live.next();
  const prompt = await live.agent('/agent/responses', {
    messageId: scan.messageId, revision: 0, text: 'Keep the worktree?', replyOptions: ['Keep it'],
  });
  live.session.agent.leaseUntil = 0;
  live.session.lastViewerActivity = Date.now() - 181_000;

  // Act
  await live.advance(0);
  const waiting = await live.state();
  const answer = await live.viewer('/api/chat-choice', {
    scanId: live.session.scanId, revision: 0, questionId: prompt.body.id, optionIndex: 0,
  });

  // Assert
  assert.equal(waiting.paused, false);
  assert.deepEqual([waiting.agent.connected, waiting.agent.connection.consumer, waiting.agent.connection.relay], [false, 'idle', 'available']);
  assert.equal(waiting.outstandingQuestionId, prompt.body.id);
  assert.equal(answer.status, 201);
  assert.equal((await live.state()).chat.at(-1).text, 'Keep it');
});

test('a late answer leaves the browser ready for a follow-up without resuming', async t => {
  // Arrange
  const live = await liveBrowser(t);
  await live.respond(await live.next());
  const question = await live.ask('Which folder contains the documents?');
  live.session.lastViewerActivity = Date.now() - 181_000;
  live.session.tick();
  const event = await live.next();

  // Act
  await live.agent('/agent/responses', {
    messageId: event.messageId, revision: 0, text: 'The editorial folder.', expectsReply: false,
  });
  live.session.tick();
  await live.session.pauseReport;
  const afterAnswer = await live.state();
  const followUp = await live.ask('What else is inside it?');

  // Assert
  assert.equal(afterAnswer.chat.find(item => item.replyTo === question.body.id)?.text, 'The editorial folder.');
  assert.equal(afterAnswer.paused, false);
  assert.equal(followUp.status, 201);
});

test('a consumer waiting through pause can receive chat after resume and can receive the end event', async t => {
  // Arrange
  const live = await liveBrowser(t);
  await live.respond(await live.next());
  const pause = async () => {
    live.session.lastViewerActivity = Date.now() - 181_000;
    await live.advance(0);
    await live.session.pauseReport;
  };
  await pause();
  let returnedEarly = false;
  const afterResume = live.agent('/agent/next?timeout=10&waitResume=1').then(result => { returnedEarly = true; return result; });

  // Act
  await delay(30);
  const beforeResume = await live.state();
  assert.equal(returnedEarly, false);
  await live.viewer('/api/reconnect', {});
  await waitForConsumer(live, 'listening');
  const listeningAfterResume = await live.state();
  const asked = await live.ask('Question after resuming');
  const resumedEvent = (await afterResume).body;
  await live.respond(resumedEvent);
  await pause();
  const afterEnd = live.agent('/agent/next?timeout=10&waitResume=1');
  await delay(30);
  await live.viewer('/api/end', {});
  const terminalEvent = (await afterEnd).body;
  await live.advance(200);

  // Assert
  assert.deepEqual([beforeResume.paused, beforeResume.agent.connected, beforeResume.agent.connection.consumer], [true, false, 'idle']);
  assert.equal(listeningAfterResume.agent.connected, true);
  assert.equal(resumedEvent.messageId, asked.body.id);
  assert.equal(terminalEvent.kind, 'session-ended');
  assert.equal(live.calls.wake, 0);
});

test('browser export and end can return the generated static HTML without accepting a file path', async t => {
  // Arrange
  const live = await liveBrowser(t);
  await live.respond(await live.next());

  // Act
  const legacy = await live.viewer('/api/export', {});
  const invalid = await live.viewer('/api/export', { download: true, path: legacy.body.snapshot });
  const exported = await live.viewer('/api/export', { download: true });
  const ended = await live.viewer('/api/end', { download: true });

  // Assert
  assert.equal(legacy.body.download, undefined);
  assert.deepEqual([invalid.status, invalid.body.error.code], [400, 'unknown-field']);
  assert.deepEqual([exported.status, ended.status, ended.body.ended], [201, 200, true]);
  for (const result of [exported, ended]) {
    const snapshot = result.body.reports.snapshot;
    assert.equal(result.body.download.filename, path.basename(snapshot));
    assert.equal(result.body.download.html, await fsp.readFile(snapshot, 'utf8'));
    assert.match(result.body.download.html, /<!doctype html>/i);
    assert.doesNotMatch(result.body.download.html, /<script\b/i);
  }
});
