import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fakeExec, idFor, makeFixture, newSession, reviewAssessment, safeAssessment, VIEWER, writeBytes } from './helpers.mjs';
import { runFixed } from '../scripts/lib/util.mjs';

/**
 * Exercise a real scan, consent and executor against a disposable VM with mutable lifecycle state.
 * @returns Fixture files and a session. Only the read-only Lume status and process probes are simulated.
 */
async function vmFixture(t) {
  const fx = await makeFixture();
  const storage = path.join(fx.home, '.lume');
  const vm = path.join(storage, 'qa');
  for (const name of ['config.json', 'disk.img', 'nvram.bin']) await writeBytes(path.join(vm, name), 64);
  const state = { name: 'qa', status: 'stopped', savedState: false, provisioningOperation: null, locationName: storage };
  const openFiles = [];
  const exec = fakeExec({ openFiles, tools: { '/fixture/lume': (args) => {
    assert.deepEqual(args, ['get', 'qa', '--storage', storage, '--format', 'json']);
    return { code: 0, stdout: JSON.stringify([state]) };
  } } });
  const session = await newSession(fx, { exec });
  session.cli = { lume: { exe: '/fixture/lume' } };
  t.after(async () => { clearInterval(session.timer); await session.running; await fx.cleanup(); });
  await session.startScan();
  const id = idFor(session, vm);
  const review = { ...reviewAssessment(id), question: 'Do you need anything inside the QA guest?', purpose: 'QA guest', consequences: ['The guest will be unavailable until restored.'] };
  const assess = (item = review) => session.assess({ scanId: session.scanId, revision: session.revision, assessments: [item] });
  const decide = choice => session.decide({ candidateId: id, revision: session.revision, choice });
  const plan = () => session.createPlan({ scanId: session.scanId, revision: session.revision, candidateIds: [id] }, VIEWER);
  return { fx, session, state, vm, id, review, assess, decide, plan, openFiles };
}

test('one stopped VM can be reviewed, moved to Trash, and restored with its guest disks together', async t => {
  // Arrange
  const { session, id, vm, assess, decide, plan } = await vmFixture(t);
  await assess();
  const item = session.viewCandidate(session.candidates.get(id));
  assert.deepEqual([item.risk, item.selected, item.reviewTarget], ['review', false, 'lume-vm']);
  await assert.rejects(plan(), { code: 'not-eligible' });
  // Act
  await decide('trash');
  const move = await plan();
  assert.deepEqual(move.entries.map(e => [e.path, e.operation, e.irreversible]), [[vm, 'trash', false]]);
  await session.confirmPlan(move.planId, move, VIEWER);
  await session.running;
  assert.equal(session.outcomes.at(-1).status, 'succeeded');
  assert.equal((await fs.stat(path.join(session.outcomes.at(-1).trashPath, 'disk.img'))).size, 64);
  const restore = await session.createRestore({ operationId: session.outcomes.at(-1).operationId, destinationMode: 'original' }, VIEWER);
  await session.confirmPlan(restore.planId, restore, VIEWER);
  await session.running;
  // Assert
  assert.equal(session.outcomes.at(-1).status, 'succeeded');
  assert.deepEqual((await fs.readdir(vm)).sort(), ['config.json', 'disk.img', 'nvram.bin']);
});

test('a VM marked safe, an unanswered assessment and a VM with unknown data cannot be selected', async t => {
  // Arrange
  const { session, vm, id, assess, review, decide } = await vmFixture(t);
  // Act / Assert
  for (const invalid of [safeAssessment(id), { ...review, question: null }, { ...review, evidence: [] }, { ...review, consequences: [] }]) {
    await assess(invalid);
    assert.equal(session.candidates.get(id).risk, 'protected');
    await assert.rejects(decide('trash'), { code: 'not-review' });
  }
  await writeBytes(path.join(vm, 'personal.txt'), 20);
  await assess();
  assert.equal(session.candidates.get(id).risk, 'protected');
});

test('a running, saved or ambiguous guest stays protected and a busy guest stays marked Keep', async t => {
  // Arrange
  const { session, vm, id, assess, state, openFiles, decide } = await vmFixture(t);
  const stopped = { ...state };
  // Act / Assert
  for (const mismatch of [{ status: 'running' }, { savedState: true }, { provisioningOperation: 'pull' }, { locationName: '/elsewhere' }, { name: 'other' }]) {
    Object.assign(state, stopped, mismatch);
    await assess();
    assert.equal(session.candidates.get(id).risk, 'protected');
  }
  Object.assign(state, stopped);
  await assess();
  await decide('keep');
  openFiles.push(path.join(vm, 'disk.img'));
  assert.equal((await decide('trash')).selected, false);
  assert.equal(session.candidates.get(id).decision?.choice, 'keep');
});

test('a VM restarted after manifest creation stays in place when the viewer confirms', async t => {
  // Arrange
  const { session, vm, assess, decide, state, plan } = await vmFixture(t);
  await assess();
  await decide('trash');
  const manifest = await plan();
  // Act
  state.status = 'running';
  await session.confirmPlan(manifest.planId, manifest, VIEWER);
  await session.running;
  // Assert
  assert.equal(session.outcomes.at(-1).status, 'skipped');
  assert.equal((await fs.stat(path.join(vm, 'disk.img'))).size, 64);
});

test('a protected disk leaf cannot be moved individually and Keep on the VM survives reassessment', async t => {
  // Arrange
  const { session, id, vm, assess, decide, plan } = await vmFixture(t);
  const disk = idFor(session, path.join(vm, 'disk.img'));
  // Act
  await assess(reviewAssessment(disk));
  await assess();
  await decide('keep');
  await assess();
  // Assert
  assert.equal(session.candidates.get(disk).risk, 'protected');
  assert.equal(session.candidates.get(id).selected, false);
  assert.equal(session.candidates.get(id).decision.choice, 'keep');
  await assert.rejects(plan(), { code: 'not-eligible' });
});

test('only ignored build directories without tracked files can enter individual Trash review', async t => {
  // Arrange
  const fx = await makeFixture();
  await fs.appendFile(path.join(fx.project, '.gitignore'), 'target/\ndist/\n');
  for (const name of ['target', 'dist', 'build']) await writeBytes(path.join(fx.project, name, 'bundle'), 64);
  assert.equal((await runFixed('/usr/bin/git', ['-C', fx.project, 'add', '-f', 'dist/bundle'])).code, 0);
  const session = await newSession(fx);
  t.after(async () => { clearInterval(session.timer); await session.running; await fx.cleanup(); });
  await session.startScan();
  const ids = ['target', 'dist', 'build'].map(name => idFor(session, path.join(fx.project, name)));
  // Act
  await session.assess({ scanId: session.scanId, revision: 0, assessments: ids.map(reviewAssessment) });
  // Assert
  assert.deepEqual(ids.map(id => session.candidates.get(id).risk), ['review', 'protected', 'protected']);
  await session.decide({ candidateId: ids[0], revision: 0, choice: 'trash' });
  const plan = await session.createPlan({ scanId: session.scanId, revision: 0, candidateIds: [ids[0]] }, VIEWER);
  await session.confirmPlan(plan.planId, plan, VIEWER);
  await session.running;
  assert.equal(session.outcomes.at(-1).status, 'succeeded');
  assert.equal((await fs.stat(path.join(fx.project, 'dist/bundle'))).size, 64);
});
