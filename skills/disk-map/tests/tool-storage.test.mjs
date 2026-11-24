import { test } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fakeExec, idFor, makeFixture, newSession, safeAssessment, VIEWER, writeBytes } from './helpers.mjs';
import { runFixed } from '../scripts/lib/util.mjs';
import { executeToolEntry, inspectToolStorage, inspectWorktrees, toolEntry } from '../scripts/lib/tool-storage.mjs';
import { dockerFixture } from './tool-storage-fixture.mjs';

/** Place a registered Git checkout in the same layout an AI tool uses without accessing real worktrees. */
async function checkout(fx, name, tool = '.codex') {
  const dir = path.join(fx.home, tool, 'worktrees', name);
  const result = await runFixed('/usr/bin/git', ['-C', fx.project, 'worktree', 'add', '-q', '-b', name, dir]);
  assert.equal(result.code, 0);
  return dir;
}

test('a mixed worktree selection removes only confirmed clean checkouts and keeps branches and newly edited files', async t => {
  // Arrange
  const fx = await makeFixture();
  const git = (...args) => runFixed('/usr/bin/git', ['-C', fx.project, ...args]);
  await git('add', '.gitignore', 'src');
  assert.equal((await git('-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '-qm', 'initial')).code, 0);
  const clean = await checkout(fx, 'clean-feature');
  const edited = await checkout(fx, 'later-edited', '.claude');
  const locked = await checkout(fx, 'locked', '.cursor');
  const generated = await checkout(fx, 'generated');
  await fsp.mkdir(path.join(generated, 'node_modules'));
  await fsp.writeFile(path.join(generated, 'node_modules', 'dependency.js'), 'fixture');
  const ignored = await checkout(fx, 'ignored');
  await git('worktree', 'lock', locked);
  await fsp.writeFile(path.join(ignored, '.env'), 'fixture');
  await fsp.appendFile(path.join(fx.project, '.git', 'info', 'exclude'), '\n.env\n');
  const session = await newSession(fx);
  t.after(async () => { clearInterval(session.timer); await fx.cleanup(); });
  await session.startScan();
  const identity = { scanId: session.scanId, revision: 0 };
  const inventory = await session.inspectTools(identity);
  const at = name => inventory.items.find(item => item.name === name);
  assert.equal(at('locked').blocked, 'wtLocked');
  assert.equal(at('ignored').blocked, 'wtProtected');
  assert.deepEqual(at('generated').generated, ['node_modules/']);
  assert.equal(at('clean-feature').group, 'Codex');
  assert.equal(at('later-edited').group, 'Claude Code');
  assert.equal(at('locked').group, 'Cursor');
  assert.equal(inventory.items.some(item => item.path === fx.project), false);
  const plan = await session.createToolPlan({ ...identity, inventoryId: inventory.id, indexes: [at('clean-feature').index, at('later-edited').index, at('generated').index] }, VIEWER);
  assert.deepEqual(plan.entries.map(item => item.path), [clean, edited, generated]);
  assert.deepEqual(plan.entries[2].generated, ['node_modules/']);
  // Act
  await fsp.writeFile(path.join(edited, 'important.txt'), 'new work');
  await session.confirmPlan(plan.planId, plan, VIEWER);
  await session.running;
  // Assert
  assert.deepEqual(session.outcomes.map(item => item.status), ['succeeded', 'skipped', 'succeeded']);
  assert.equal(await fsp.readFile(path.join(ignored, '.env'), 'utf8'), 'fixture');
  assert.equal((await git('branch', '--list', 'clean-feature')).stdout.trim(), 'clean-feature');
  assert.equal(await fsp.readFile(path.join(edited, 'important.txt'), 'utf8'), 'new work');
  assert.equal(session.scan.tree.nodes[session.scan.tree.findByPath(clean)]?.removed ?? true, true);
  await assert.rejects(fsp.stat(clean), { code: 'ENOENT' });
});

test('explicit review seals every ignored path and changed descendants prevent non-forced removal', async t => {
  // Arrange
  const fx = await makeFixture();
  const git = (...args) => runFixed('/usr/bin/git', ['-C', fx.project, ...args]);
  await git('add', '.gitignore', 'src');
  assert.equal((await git('-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '-qm', 'initial')).code, 0);
  await fsp.appendFile(path.join(fx.project, '.git', 'info', 'exclude'), '\n/scratch/\n/note local.txt\n');
  const changed = await checkout(fx, 'reviewed-then-edited');
  const approved = await checkout(fx, 'reviewed-and-approved');
  for (const dir of [changed, approved]) {
    // The ignored directory represents its entire subtree, including files not listed individually by Git.
    await fsp.mkdir(path.join(dir, 'scratch'));
    await fsp.writeFile(path.join(dir, 'scratch', 'artifact.txt'), 'fixture content');
    await fsp.writeFile(path.join(dir, 'note local.txt'), 'fixture content');
  }
  const mutations = [];
  const exec = fakeExec();
  const session = await newSession(fx, { exec: (file, args, options) => {
    if (file === '/usr/bin/git' && args.includes('remove')) mutations.push(args.slice(args.indexOf('worktree')));
    return exec(file, args, options);
  } });
  t.after(async () => { clearInterval(session.timer); await fx.cleanup(); });
  await session.startScan();
  const { items } = await inspectToolStorage(session);
  const accepted = items.find(row => row.path === approved);
  const stale = items.find(row => row.path === changed);
  assert.equal(accepted.blocked, 'wtIgnored');
  assert.match(accepted.review.key, /^[a-f0-9]{64}$/);
  assert.notEqual(accepted.review.key, stale.review.key);
  assert.deepEqual(accepted.residue, ['!! note local.txt', '!! scratch/']);
  assert.equal(accepted.residueTruncated, false);
  assert.equal(await toolEntry(session, accepted, null), null);
  session.worktreeDecisions = new Map([[accepted.review.key, 'remove'], [stale.review.key, 'remove']]);

  // Act
  const planEntry = await toolEntry(session, accepted, null);
  const staleEntry = await toolEntry(session, stale, null);
  await fsp.appendFile(path.join(changed, 'scratch', 'artifact.txt'), ' later bytes');
  const [changedRow, approvedRow] = await inspectWorktrees(session, [stale.nodeId, accepted.nodeId]);
  const skipped = await executeToolEntry(staleEntry, session, () => true);
  const succeeded = await executeToolEntry(planEntry, session, () => true);

  // Assert
  assert.equal(planEntry.reviewed, true);
  assert.deepEqual(planEntry.generated, ['note local.txt', 'scratch/']);
  assert.notEqual(changedRow.review.key, stale.review.key);
  assert.equal(approvedRow.review.key, accepted.review.key);
  assert.equal(skipped.status, 'skipped');
  assert.equal(succeeded.status, 'succeeded');
  assert.deepEqual(mutations, [['worktree', 'remove', '--', approved]]);
  assert.equal(await fsp.readFile(path.join(changed, 'scratch', 'artifact.txt'), 'utf8'), 'fixture content later bytes');
  assert.equal((await git('branch', '--list', 'reviewed-and-approved')).stdout.trim(), 'reviewed-and-approved');
  await assert.rejects(fsp.stat(approved), { code: 'ENOENT' });
});

test('the worktree review keeps hidden index changes, active operations, protected descendants and reflog-only commits unavailable', async t => {
  // Arrange
  const fx = await makeFixture();
  const git = (dir, ...args) => runFixed('/usr/bin/git', ['-C', dir, ...args]);
  await git(fx.project, 'add', '.gitignore', 'src');
  assert.equal((await git(fx.project, '-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '-qm', 'initial')).code, 0);
  await fsp.appendFile(path.join(fx.project, '.git', 'info', 'exclude'), '\n/scratch/\n');
  const hidden = await checkout(fx, 'hidden-index');
  const active = await checkout(fx, 'active-operation');
  const busy = await checkout(fx, 'open-handle');
  const kept = await checkout(fx, 'kept-descendant');
  const protectedDir = await checkout(fx, 'protected-descendant');
  const reflog = await checkout(fx, 'reflog-only-commit');
  const checkouts = [hidden, active, busy, kept, protectedDir, reflog];
  for (const dir of checkouts) {
    await fsp.mkdir(path.join(dir, 'scratch'));
    await fsp.writeFile(path.join(dir, 'scratch', 'artifact.txt'), 'fixture content');
  }
  assert.equal((await git(hidden, 'update-index', '--skip-worktree', 'src/index.js')).code, 0);
  const activeAdmin = (await git(active, 'rev-parse', '--absolute-git-dir')).stdout.trimEnd();
  await fsp.writeFile(path.join(activeAdmin, 'index.lock'), '');
  await fsp.writeFile(path.join(protectedDir, 'scratch', '.env'), 'private fixture');
  assert.equal((await git(reflog, 'switch', '--detach', '-q')).code, 0);
  assert.equal((await git(reflog, '-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '--allow-empty', '-qm', 'local only')).code, 0);
  assert.equal((await git(reflog, 'switch', '-q', 'reflog-only-commit')).code, 0);
  const session = await newSession(fx, { exec: fakeExec({ openFiles: [busy] }) });
  t.after(async () => { clearInterval(session.timer); await fx.cleanup(); });
  await session.startScan();
  session.policyCtx.preservedPaths = () => [{ path: path.join(kept, 'scratch'), keep: true, scope: 'subtree' }];

  // Act
  const { items } = await inspectToolStorage(session);
  const at = dir => items.find(row => row.path === dir);

  // Assert
  assert.deepEqual(checkouts.map(dir => at(dir).blocked),
    ['wtIndex', 'wtInProgress', 'wtInUse', 'wtProtected', 'wtProtected', 'wtReflog']);
  for (const dir of checkouts) {
    assert.equal(at(dir).review, undefined);
    assert.deepEqual(at(dir).residue, ['!! scratch/']);
    assert.equal(await toolEntry(session, at(dir), null), null);
  }
  assert.deepEqual(at(protectedDir).blockDetail, { reason: 'Protected: private environment configuration.', path: 'scratch/.env' });
  assert.equal(at(reflog).blockDetail.reason, 'The HEAD reflog contains a commit unreachable from any retained branch, remote or tag.');
});

test('an incomplete filename list is reported as truncated and cannot authorize a worktree removal', async t => {
  // Arrange
  const fx = await makeFixture();
  const git = (...args) => runFixed('/usr/bin/git', ['-C', fx.project, ...args]);
  await git('add', '.gitignore', 'src');
  assert.equal((await git('-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '-qm', 'initial')).code, 0);
  await fsp.appendFile(path.join(fx.project, '.git', 'info', 'exclude'), '\n/scratch-*.txt\n');
  const checkoutPath = await checkout(fx, 'many-ignored-paths');
  await Promise.all(Array.from({ length: 101 }, (_, index) => fsp.writeFile(path.join(checkoutPath, `scratch-${String(index).padStart(3, '0')}.txt`), 'fixture')));
  const session = await newSession(fx);
  t.after(async () => { clearInterval(session.timer); await fx.cleanup(); });
  await session.startScan();

  // Act
  const { items } = await inspectToolStorage(session);
  const row = items.find(item => item.path === checkoutPath);

  // Assert
  assert.equal(row.blocked, 'wtUnknown');
  assert.equal(row.residueTruncated, true);
  assert.equal(row.residue.length, 100);
  assert.equal(row.residue[0], '!! scratch-000.txt');
  assert.equal(row.residue[99], '!! scratch-099.txt');
  assert.equal(row.review, undefined);
  assert.equal(await toolEntry(session, row, null), null);
});

test('a single manifest can combine map folders, worktrees and Docker without overlapping or stale entries', async t => {
  // Arrange
  const fx = await makeFixture();
  const git = (...args) => runFixed('/usr/bin/git', ['-C', fx.project, ...args]);
  await git('add', '.gitignore', 'src');
  assert.equal((await git('-c', 'user.name=Fixture', '-c', 'user.email=local@example.invalid', 'commit', '-qm', 'initial')).code, 0);
  const checkoutPath = await checkout(fx, 'worktree-with-output');
  const nested = path.join(checkoutPath, '.next');
  const mainOutput = path.join(fx.project, '.next');
  await writeBytes(path.join(nested, 'output.js'), 128);
  const engine = dockerFixture();
  const session = await newSession(fx, { exec: fakeExec({ tools: { '/fixture/docker': engine.exec } }) });
  t.after(async () => { clearInterval(session.timer); await fx.cleanup(); });
  await session.startScan();
  session.cli.docker = { exe: '/fixture/docker' };
  const identity = { scanId: session.scanId, revision: 0 };
  const nestedId = idFor(session, nested);
  const mainOutputId = idFor(session, mainOutput);
  await session.assess({ ...identity, assessments: [safeAssessment(nestedId), safeAssessment(mainOutputId)] });
  session.setSelection({ ...identity, candidateIds: [nestedId, mainOutputId], selected: true });
  const inventory = await session.inspectTools(identity);
  const selected = { ...identity, inventoryId: inventory.id, indexes: [
    inventory.items.find(row => row.path === checkoutPath).index,
    inventory.items.find(row => row.type === 'containers').index,
  ] };

  // Act
  await assert.rejects(session.createToolPlan({ ...selected, candidateIds: [nestedId] }, VIEWER), { code: 'overlap' });
  // Test the same directory spelled with an explicit dot segment.
  session.candidates.get(nestedId).path = checkoutPath + '/./.next';
  await assert.rejects(session.createToolPlan({ ...selected, candidateIds: [nestedId] }, VIEWER), { code: 'overlap' });
  const linked = path.join(fx.home, 'linked-checkout');
  await fsp.symlink(checkoutPath, linked);
  session.candidates.get(nestedId).path = path.join(linked, '.next');
  await assert.rejects(session.createToolPlan({ ...selected, candidateIds: [nestedId] }, VIEWER), { code: 'overlap' });
  assert.equal(session.plans.size, 0);
  const plan = await session.createToolPlan({ ...selected, candidateIds: [mainOutputId] }, VIEWER);
  await fsp.writeFile(path.join(mainOutput, 'changed'), 'new content');
  await assert.rejects(session.createToolPlan({ ...selected, candidateIds: [mainOutputId] }, VIEWER), { code: 'plan-stale' });

  // Assert
  assert.equal(session.plans.size, 1);
  assert.deepEqual(plan.entries.map(({ path }) => path), [mainOutput, checkoutPath, 'desktop-linux/containers/test-worker [' + 'a'.repeat(64) + ']']);
  assert.equal(plan.entries.some(entry => Object.hasOwn(entry, 'tool')), false);
  assert.deepEqual(engine.mutations, []);
});

test('Docker cleanup binds to one local daemon and only removes object IDs that still qualify after confirmation', async t => {
  // Arrange
  const fx = await makeFixture();
  const engine = dockerFixture();
  const session = await newSession(fx, { exec: fakeExec({ tools: { '/fixture/docker': engine.exec } }) });
  t.after(async () => { clearInterval(session.timer); await fx.cleanup(); });
  await session.startScan();
  session.cli.docker = { exe: '/fixture/docker' };
  const identity = { scanId: session.scanId, revision: 0 };
  const inv = await session.inspectTools(identity);
  assert.deepEqual(inv.items.map(row => [row.type, row.blocked]), [
    ['containers', null], ['networks', null], ['images', null], ['images', 'dockerImageActive'], ['buildCache', null],
  ]);
  const plan = await session.createToolPlan({ ...identity, inventoryId: inv.id, indexes: inv.items.filter(row => !row.blocked).map(row => row.index) }, VIEWER);
  assert.deepEqual(engine.mutations, []);
  // Act
  engine.state.running = true;
  await session.confirmPlan(plan.planId, plan, VIEWER);
  await session.running;
  // Assert
  assert.deepEqual(session.outcomes.map(row => row.status), ['skipped', 'succeeded', 'succeeded', 'succeeded']);
  assert.deepEqual(engine.mutations, [
    ['network', 'rm', 'b'.repeat(64)], ['image', 'rm', '--no-prune', 'sha256:' + 'c'.repeat(64)],
    ['buildx', 'prune', '--builder', 'desktop-linux', '--filter', 'id=cache0123456789', '--force'],
  ]);
  engine.state.remote = true;
  const offline = await session.inspectTools({ ...identity, revision: 1 });
  assert.equal(offline.context, null);
  assert.equal(offline.items.length, 0);
});

test('Docker cannot plan a network referenced by a stopped container', async t => {
  // Arrange
  const fx = await makeFixture();
  const engine = dockerFixture();
  engine.state.networkInUse = true;
  const session = await newSession(fx, { exec: fakeExec({ tools: { '/fixture/docker': engine.exec } }) });
  t.after(async () => { clearInterval(session.timer); await fx.cleanup(); });
  await session.startScan();
  session.cli.docker = { exe: '/fixture/docker' };
  const identity = { scanId: session.scanId, revision: 0 };

  // Act
  const inventory = await session.inspectTools(identity);
  const network = inventory.items.find(row => row.type === 'networks');
  const plan = session.createToolPlan({ ...identity, inventoryId: inventory.id, indexes: [network.index] }, VIEWER);

  // Assert
  assert.equal(network.blocked, 'dockerNetworkActive');
  await assert.rejects(plan, { code: 'not-eligible' });
  assert.deepEqual(engine.mutations, []);
});
