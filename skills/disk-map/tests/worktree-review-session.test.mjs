import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBridge } from '../scripts/lib/bridge.mjs';
import { runFixed, writePrivateJson } from '../scripts/lib/util.mjs';
import { makeFixture, newSession } from './helpers.mjs';

const assetsDir = fileURLToPath(new URL('../assets', import.meta.url));
const cliPath = fileURLToPath(new URL('../scripts/disk-map.mjs', import.meta.url));

/** Start the real bridge with disposable Git worktrees and stubbed process probes. */
async function worktreeSession(t) {
  const fx = await makeFixture();
  t.after(fx.cleanup);
  const git = async (...args) => {
    const result = await runFixed('/usr/bin/git', ['-C', fx.project, ...args]);
    assert.equal(result.code, 0, result.stderr);
  };
  await fsp.appendFile(path.join(fx.project, '.gitignore'), '\n.review-cache/\n');
  await git('add', '.gitignore', 'src');
  await git('-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '-qm', 'initial');
  for (const name of ['alpha', 'beta', 'dirty', 'private']) {
    const dir = path.join(fx.home, '.codex', 'worktrees', name);
    await git('worktree', 'add', '-qb', name, dir);
    await fsp.mkdir(path.join(dir, '.review-cache'));
    await fsp.writeFile(path.join(dir, '.review-cache', 'state.log'), 'fixture content');
  }
  const target = name => path.join(fx.home, '.codex', 'worktrees', name);
  await fsp.appendFile(path.join(target('dirty'), 'src', 'index.js'), '\nnew tracked work\n');
  await fsp.writeFile(path.join(target('private'), '.review-cache', '.env'), 'fixture protected value');
  const session = await newSession(fx);
  t.after(() => clearInterval(session.timer));
  await session.startScan();
  const bridge = await startBridge(session, { assetsDir });
  t.after(() => new Promise(resolve => {
    bridge.server.closeAllConnections();
    bridge.server.close(resolve);
  }));
  const request = async (route, headers, body) => {
    const response = await fetch(bridge.origin + route, {
      method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const json = { 'Content-Type': 'application/json' };
  const login = await request('/api/session', { ...json, Origin: bridge.origin }, { token: new URL(bridge.viewerUrl).hash.slice(3) });
  assert.equal(login.status, 200);
  const agent = (route, body) => request(route, { ...json, Authorization: `Bearer ${bridge.agentToken}` }, body);
  const viewer = (route, body) => request(route, { ...json, Origin: bridge.origin, Authorization: `Bearer ${login.body.viewerToken}` }, body);
  const identity = { scanId: session.scanId, revision: 0 };
  const sessionFile = path.join(fx.base, 'cli-session.json');
  const reviewFile = path.join(fx.base, 'worktree-review.json');
  await writePrivateJson(sessionFile, { origin: bridge.origin, agentToken: bridge.agentToken });
  return { target, session, viewer, agent, identity, sessionFile, reviewFile };
}

test('a shared chat question attaches server-owned evidence for multiple worktrees including hard blockers', async t => {
  // Arrange
  const { agent, viewer, identity, target } = await worktreeSession(t);
  const { body: inventory } = await viewer('/api/tool-storage', identity);
  const alpha = inventory.items.find(row => row.name === 'alpha');
  const dirty = inventory.items.find(row => row.name === 'dirty');
  const privateRow = inventory.items.find(row => row.name === 'private');
  await agent('/agent/next?timeout=1');

  // Act
  const asked = await viewer('/api/chat', { ...identity, candidateIds: [], text: 'What remains in these worktrees?', inventoryId: inventory.id, worktreeIndexes: [alpha.index, dirty.index, privateRow.index] });
  const event = await agent('/agent/next?timeout=1');
  await agent('/agent/responses', { messageId: event.body.messageId, revision: 0, text: 'These worktrees have ignored files, tracked changes, and a protected path respectively.' });
  const { body: state } = await viewer('/api/state');

  // Assert
  assert.equal(asked.status, 201);
  assert.equal(event.body.messageId, asked.body.id);
  assert.deepEqual(event.body.payload.worktrees.map(({ path, blocked }) => [path, blocked]), [[target('alpha'), 'wtIgnored'], [target('dirty'), 'wtChanges'], [target('private'), 'wtProtected']]);
  assert.deepEqual(event.body.payload.worktrees[0].review.paths, ['.review-cache/']);
  assert.deepEqual(event.body.payload.worktrees[1].residue.sort(), [' M src/index.js', '!! .review-cache/'].sort());
  assert.equal(event.body.payload.worktrees[1].review, null);
  assert.equal(event.body.payload.worktrees[2].blockDetail.path, '.review-cache/.env');
  assert.equal(event.body.payload.worktrees[2].review, null);
  assert.equal(event.body.payload.worktrees[0].digest, undefined);
  assert.equal(JSON.stringify(event.body.payload).includes('fixture protected value'), false);
  assert.deepEqual(state.chat.map(({ role, worktrees }) => [role, worktrees?.length]), [['user', 3], ['agent', undefined]]);
});

test('an explicit batch decision updates viewer eligibility and a later keep invalidates the unconfirmed manifest', async t => {
  // Arrange
  const { agent, viewer, identity, target, session, sessionFile, reviewFile } = await worktreeSession(t);
  const { body: viewerInventory } = await viewer('/api/tool-storage', identity);
  const { body: agentInventory } = await agent('/agent/tool-storage');
  const alpha = agentInventory.items.find(row => row.name === 'alpha');
  const beta = agentInventory.items.find(row => row.name === 'beta');
  const indexes = [viewerInventory.items.find(row => row.name === 'alpha').index];
  const selection = { ...identity, inventoryId: viewerInventory.id, indexes };
  const before = await viewer('/api/tool-plans', selection);
  await writePrivateJson(reviewFile, { ...identity, decisions: [{ key: alpha.review.key, decision: 'remove' }, { key: beta.review.key, decision: 'keep' }] });

  // Act
  const recorded = await runFixed(process.execPath, [cliPath, 'worktree-review', '--session', sessionFile, '--file', reviewFile]);
  const state = await viewer('/api/state');
  const plan = await viewer('/api/tool-plans', selection);
  const declined = await agent('/agent/worktree-review', { ...identity, decisions: [{ key: alpha.review.key, decision: 'keep' }] });
  const confirmation = await viewer(`/api/plans/${plan.body.planId}/confirm`, { manifestHash: plan.body.manifestHash, nonce: plan.body.nonce });
  const refreshed = await viewer('/api/tool-storage', identity);

  // Assert
  assert.deepEqual([before.status, before.body.error.code], [409, 'not-eligible']);
  assert.equal(recorded.code, 0, recorded.stderr);
  assert.deepEqual(state.body.worktreeDecisions, { [alpha.review.key]: 'remove', [beta.review.key]: 'keep' });
  assert.equal(plan.status, 201);
  assert.deepEqual(plan.body.entries.map(({ path }) => path), [target('alpha')]);
  assert.equal(declined.status, 200);
  assert.deepEqual([confirmation.status, confirmation.body.error.code], [409, 'plan-stale']);
  assert.deepEqual(refreshed.body.items.filter(row => row.review).map(row => row.decision), ['keep', 'keep']);
  assert.equal(session.running, null);
  assert.equal(await fsp.readFile(path.join(target('alpha'), '.review-cache', 'state.log'), 'utf8'), 'fixture content');
});

test('changed, fabricated and old-revision worktree evidence reject the complete batch', async t => {
  // Arrange
  const { agent, viewer, identity, session, target } = await worktreeSession(t);
  const { body: inventory } = await agent('/agent/tool-storage');
  const alpha = inventory.items.find(row => row.name === 'alpha');
  const beta = inventory.items.find(row => row.name === 'beta');
  const decisions = [{ key: alpha.review.key, decision: 'remove' }, { key: beta.review.key, decision: 'remove' }];
  const route = '/agent/worktree-review';
  await fsp.appendFile(path.join(target('beta'), '.review-cache', 'state.log'), '\nnew evidence');

  // Act
  const changed = await agent(route, { ...identity, decisions });
  const fabricated = await agent(route, { ...identity, decisions: [decisions[0], { key: 'a'.repeat(64), decision: 'keep' }] });
  const duplicates = await agent(route, { ...identity, decisions: [decisions[0], { ...decisions[0], decision: 'keep' }] });
  const state = await viewer('/api/state');
  await session.startScan();
  const stale = await agent(route, { ...identity, decisions });

  // Assert
  assert.deepEqual([changed, fabricated, duplicates, stale].map(({ status, body }) => [status, body.error.code]), [
    [409, 'stale-worktree-review'], [409, 'stale-worktree-review'], [400, 'invalid-field'], [409, 'stale-revision'],
  ]);
  assert.deepEqual(state.body.worktreeDecisions, {});
});

test('the viewer can review and plan ignored residue offline while a newer Keep defeats an old click', async t => {
  // Arrange
  const { agent, viewer, identity, target, session } = await worktreeSession(t);
  const { body: agentInventory } = await agent('/agent/tool-storage');
  session.agent.leaseUntil = 0;
  session.tick();
  const { body: inventory } = await viewer('/api/tool-storage', identity);
  const alpha = inventory.items.find(row => row.name === 'alpha');
  const selection = { ...identity, inventoryId: inventory.id, indexes: [alpha.index] };
  const review = { ...identity, inventoryId: inventory.id, worktreeReviewVersion: inventory.worktreeReviewVersion, decisions: [{ key: alpha.review.key, decision: 'remove' }] };

  // Act
  const forged = await viewer('/api/worktree-review', { ...review, decisions: [{ key: '1'.repeat(64), decision: 'remove' }] });
  const approved = await viewer('/api/worktree-review', review);
  const repeated = await viewer('/api/worktree-review', review);
  const plan = await viewer('/api/tool-plans', selection);
  const kept = await viewer('/api/worktree-review', { ...review, worktreeReviewVersion: approved.body.worktreeReviewVersion, decisions: [{ key: alpha.review.key, decision: 'keep' }] });
  const staleViewer = await viewer('/api/worktree-review', review);
  const remainedOffline = !session.agentStatus().connected;
  const staleAgent = await agent('/agent/worktree-review', { ...identity, decisions: [{ key: agentInventory.items.find(row => row.name === 'alpha').review.key, decision: 'remove' }] });
  const confirm = await viewer(`/api/plans/${plan.body.planId}/confirm`, { manifestHash: plan.body.manifestHash, nonce: plan.body.nonce });

  // Assert
  assert.equal(remainedOffline, true);
  assert.deepEqual([forged.status, approved.status, repeated.status, plan.status, kept.status, staleViewer.status, staleAgent.status, confirm.status],
    [409, 200, 200, 201, 200, 409, 409, 409]);
  assert.equal(approved.body.worktreeReviewVersion, 2);
  assert.equal(repeated.body.worktreeReviewVersion, 2);
  assert.deepEqual(plan.body.entries.map(({ path, generated, reviewed }) => [path, generated, reviewed]), [[target('alpha'), ['.review-cache/'], true]]);
  assert.equal(confirm.body.error.code, 'plan-stale');
  assert.equal(await fsp.readFile(path.join(target('alpha'), '.review-cache', 'state.log'), 'utf8'), 'fixture content');

  // Removing the ignored residue does not erase Keep in the same scan.
  await fsp.rm(path.join(target('alpha'), '.review-cache'), { recursive: true });
  const { body: refreshed } = await viewer('/api/tool-storage', identity);
  assert.deepEqual(refreshed.items.filter(row => row.name === 'alpha').map(({ blocked, decision }) => [blocked, decision]), [['wtKept', 'keep']]);
});

test('clicking a chat option sends its exact text and original worktree evidence once', async t => {
  // Arrange
  const { agent, viewer, identity, target, sessionFile, reviewFile } = await worktreeSession(t);
  const { body: inventory } = await viewer('/api/tool-storage', identity);
  const alpha = inventory.items.find(row => row.name === 'alpha');
  await agent('/agent/next?timeout=1');
  const asked = await viewer('/api/chat', { ...identity, candidateIds: [], text: 'What are my choices?', inventoryId: inventory.id, worktreeIndexes: [alpha.index] });
  await agent('/agent/next?timeout=1');
  await writePrivateJson(reviewFile, { messageId: asked.body.id, revision: 0, text: 'Which option?', expectsReply: true, replyOptions: ['Keep this checkout', 'Allow selection for removal'] });

  // Act
  const sent = await runFixed(process.execPath, [cliPath, 'respond', '--session', sessionFile, '--file', reviewFile]);
  assert.equal(sent.code, 0, sent.stderr);
  const questionId = JSON.parse(sent.stdout).id;
  const waiting = await viewer('/api/state');
  const choice = { ...identity, questionId, optionIndex: 1 };
  const invalid = await viewer('/api/chat-choice', { ...choice, optionIndex: 2 });
  const answers = await Promise.all([viewer('/api/chat-choice', choice), viewer('/api/chat-choice', choice)]);
  const event = await agent('/agent/next?timeout=1');
  const state = await viewer('/api/state');

  // Assert
  assert.equal(waiting.body.outstandingQuestionId, questionId);
  assert.deepEqual(waiting.body.chat.at(-1).replyOptions, ['Keep this checkout', 'Allow selection for removal']);
  assert.deepEqual([invalid.status, invalid.body.error.code], [400, 'invalid-option']);
  assert.deepEqual(answers.map(answer => answer.status).sort(), [201, 409]);
  assert.equal(answers.find(answer => answer.status === 409).body.error.code, 'stale-question');
  assert.equal(event.body.payload.text, 'Allow selection for removal');
  assert.equal(event.body.payload.replyTo, questionId);
  assert.deepEqual(event.body.payload.worktrees.map(row => row.path), [target('alpha')]);
  assert.equal(state.body.outstandingQuestionId, null);
  assert.deepEqual(state.body.worktreeDecisions, {});
  assert.deepEqual(state.body.chat.map(({ role, text }) => [role, text]), [['user', 'What are my choices?'], ['agent', 'Which option?'], ['user', 'Allow selection for removal']]);
});
