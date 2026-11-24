import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startBridge } from '../scripts/lib/bridge.mjs';
import { fakeExec, idFor, makeFixture, scannedSession, VIEWER, writeBytes } from './helpers.mjs';

test('the viewer can check an unassessed file and confirm only that exact Trash target', async (t) => {
  // Arrange
  const fx = await makeFixture();
  t.after(fx.cleanup);
  const target = path.join(fx.home, 'Downloads', 'discard.mov');
  const keep = path.join(fx.home, 'Downloads', 'keep.mov');
  await writeBytes(target, 500_000);
  await writeBytes(keep, 600_000);
  const session = await scannedSession(fx);
  t.after(() => clearInterval(session.timer));
  const { origin, viewerUrl, server } = await startBridge(session, { assetsDir: fileURLToPath(new URL('../assets/', import.meta.url)) });
  t.after(() => server.close());
  const headers = { Origin: origin, 'Content-Type': 'application/json' };
  const post = (route, body) => fetch(origin + route, { method: 'POST', headers, body: JSON.stringify(body) });
  const login = await post('/api/session', { token: new URL(viewerUrl).hash.slice(3) });
  headers.Authorization = 'Bearer ' + (await login.json()).viewerToken;
  const base = { scanId: session.scanId, revision: 0 };
  const candidateId = idFor(session, target);

  // Act
  const stage = await post('/api/stage-trash', { ...base, candidateId });
  assert.equal(stage.status, 200, await stage.text());
  const state = await fetch(origin + '/api/state', { headers }).then(res => res.json());
  const prepared = await post('/api/plans', { ...base, candidateIds: [candidateId] });
  const plan = await prepared.json();
  assert.equal(prepared.status, 201, JSON.stringify(plan));
  assert.equal((await fsp.readFile(target)).length, 500_000);
  const confirmed = await post(`/api/plans/${plan.planId}/confirm`, { manifestHash: plan.manifestHash, nonce: plan.nonce });
  assert.equal(confirmed.status, 202);
  await session.running;

  // Assert
  assert.equal(state.summary.selected.count, 1);
  assert.deepEqual(plan.entries.map(item => [item.path, item.operation, item.irreversible]), [[target, 'trash', false]]);
  assert.equal(session.outcomes.at(-1).status, 'succeeded');
  assert.equal((await fsp.readFile(session.outcomes.at(-1).trashPath)).length, 500_000);
  await assert.rejects(fsp.access(target), { code: 'ENOENT' });
  assert.equal((await fsp.readFile(keep)).length, 600_000);
});

test('ordinary Trash staging preserves busy folders, private files, Git roots and worktree containers', async (t) => {
  // Arrange
  const fx = await makeFixture();
  t.after(fx.cleanup);
  const busy = path.join(fx.home, 'Downloads', 'recording');
  const active = path.join(busy, 'live.wav');
  const privateFolder = path.join(fx.home, 'secrets-export');
  const privateFile = path.join(privateFolder, '.env.local');
  const worktrees = path.join(fx.home, '.codex', 'worktrees');
  await writeBytes(active, 10_000);
  await writeBytes(privateFile, 100);
  await fsp.mkdir(worktrees, { recursive: true });
  const session = await scannedSession(fx, { exec: fakeExec({ openFiles: [active] }) });
  t.after(() => clearInterval(session.timer));
  const base = { scanId: session.scanId, revision: 0 };

  // Act & Assert
  for (const [target, reason] of [
    [busy, /open file/],
    [privateFolder, /private environment configuration/],
    [privateFile, /private environment configuration/],
    [fx.project, /repository or worktree root/],
    [worktrees, /choose individual worktrees/],
  ]) {
    await assert.rejects(() => session.stageMapTrash({ ...base, candidateId: idFor(session, target) }), { code: 'not-eligible', message: reason });
    await fsp.access(target);
  }
  assert.equal(session.getState(-1).summary.selected.count, 0);
  assert.deepEqual(await fsp.readdir(fx.trash), []);
});

test('a changed file deep inside a checked folder cannot enter the cleanup manifest', async (t) => {
  // Arrange
  const fx = await makeFixture();
  t.after(fx.cleanup);
  const target = path.join(fx.home, 'Movies', 'old-demo');
  const nested = path.join(target, 'exports', 'clip.mov');
  await writeBytes(nested, 5000);
  const session = await scannedSession(fx);
  t.after(() => clearInterval(session.timer));
  const base = { scanId: session.scanId, revision: 0 };
  const candidateId = idFor(session, target);
  await session.stageMapTrash({ ...base, candidateId });
  await writeBytes(nested, 6000);

  // Act & Assert
  await assert.rejects(() => session.createPlan({ ...base, candidateIds: [candidateId] }, VIEWER), { code: 'nothing-to-clean' });
  assert.equal(session.getState(-1).summary.selected.count, 0);
  assert.equal((await fsp.readFile(nested)).length, 6000);
  assert.deepEqual(await fsp.readdir(fx.trash), []);
});

test('a change during the open-file probe after confirmation preserves the checked folder', async (t) => {
  // Arrange
  const fx = await makeFixture();
  t.after(fx.cleanup);
  const target = path.join(fx.home, 'Movies', 'old-demo');
  const nested = path.join(target, 'exports', 'clip.mov');
  await writeBytes(nested, 5000);
  const delegate = fakeExec();
  let session;
  const exec = async (file, args, options) => {
    if (file === '/usr/sbin/lsof' && session.phase === 'cleaning') await writeBytes(nested, 6000);
    return delegate(file, args, options);
  };
  session = await scannedSession(fx, { exec });
  t.after(() => clearInterval(session.timer));
  const base = { scanId: session.scanId, revision: 0 };
  const candidateId = idFor(session, target);
  await session.stageMapTrash({ ...base, candidateId });
  const plan = await session.createPlan({ ...base, candidateIds: [candidateId] }, VIEWER);

  // Act
  await session.confirmPlan(plan.planId, { manifestHash: plan.manifestHash, nonce: plan.nonce }, VIEWER);
  await session.running;

  // Assert
  assert.equal(session.outcomes.at(-1).status, 'skipped');
  assert.equal((await fsp.readFile(nested)).length, 6000);
  assert.deepEqual(await fsp.readdir(fx.trash), []);
});
