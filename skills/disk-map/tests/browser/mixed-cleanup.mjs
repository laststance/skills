#!/usr/bin/env node
// Run with: env -u CODEX_THREAD_ID node tests/browser/mixed-cleanup.mjs [absolute-output-dir]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startBridge } from '../../scripts/lib/bridge.mjs';
import { fakeExec, idFor, makeFixture, newSession, safeAssessment, writeBytes } from '../helpers.mjs';
import { dockerFixture } from '../tool-storage-fixture.mjs';

const out = path.resolve(process.argv[2] ?? await fsp.mkdtemp(path.join(os.tmpdir(), 'disk-map-mixed-')));
await fsp.mkdir(out, { recursive: true });
const fx = await makeFixture();
const engine = dockerFixture();
const session = await newSession(fx, { locale: 'ja', exec: fakeExec({ tools: { '/fixture/docker': engine.exec } }) });
const execute = promisify(execFile);
const browserName = 'disk-map-mixed-' + randomUUID().slice(0, 8);
const git = (...args) => execute('/usr/bin/git', ['-C', fx.project, ...args]);
let bridge;
let recording = false;

/**
 * Drive the fixture viewer in a separate browser session and report failed actions.
 *
 * @example
 * await cli('resize', '1440', '900');
 */
async function cli(...args) {
  const result = await execute(process.env.DISK_MAP_PLAYWRIGHT_CLI ?? 'playwright-cli',
    ['-s=' + browserName, ...args], { cwd: out, timeout: 45_000 }).catch(error => ({
      stdout: error.stdout ?? '', stderr: error.stderr ?? '', failed: error.code ?? error.signal,
    }));
  if (result.failed || result.stdout.includes('### Error')) {
    const report = result.stdout.includes('### Error') ? result.stdout.split('### Error').at(-1).trim() : result.stderr;
    const detail = report || `Playwright CLI failed at ${args[0]}`;
    throw new Error(bridge ? detail.replaceAll(bridge.viewerUrl, '<viewer>') : detail);
  }
}

/**
 * Run a browser assertion against the real page with only fixture data.
 *
 * @example
 * await browser(async page => { await page.locator('#cleanup').waitFor(); });
 */
function browser(action, arg) {
  return cli('run-code', `async page => {
    const check = (value, message) => { if (!value) throw new Error(message); };
    page.setDefaultTimeout(12_000);
    await (${action})(page, ${JSON.stringify(arg)});
  }`);
}

try {
  // Arrange
  const safeOutput = path.join(fx.project, '.next');
  const file = path.join(fx.home, 'Movies', 'old-demo', 'take-1.mov');
  const slot = path.join(fx.home, '.codex', 'worktrees', 'fixture-session-42');
  const worktree = path.join(slot, 'nested-catalog');
  const otherWorktree = path.join(slot, 'untouched-checkout');
  const dockerPath = 'desktop-linux/containers/test-worker [' + 'a'.repeat(64) + ']';
  const selectedPaths = [file, worktree, dockerPath].sort();
  await git('add', '.gitignore', 'src');
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial');
  await git('worktree', 'add', '-qb', 'nested-catalog', worktree);
  await git('worktree', 'add', '-qb', 'untouched-checkout', otherWorktree);
  await writeBytes(path.join(worktree, 'node_modules', 'fixture.js'), 4 * 1024 * 1024);
  await writeBytes(path.join(otherWorktree, 'node_modules', 'untouched.js'), 128 * 1024);
  await session.startScan();
  session.cli.docker = { exe: '/fixture/docker' };
  await session.assess({ scanId: session.scanId, revision: 0, assessments: [safeAssessment(idFor(session, safeOutput))] });
  session.agent.leaseUntil = 0;
  session.tick();
  assert.equal(session.agentStatus().connected, false);
  bridge = await startBridge(session, { assetsDir: fileURLToPath(new URL('../../assets/', import.meta.url)) });
  await cli('open', '--browser=chromium');
  await cli('resize', '1440', '900');
  await cli('video-start', 'mixed-cleanup.webm', '--size=1440x900', '--cursor');
  recording = true;

  // Act
  await browser(async (page, { url, file, worktree }) => {
    await page.goto(url);
    await page.locator('#status', { hasText: '読み取り専用スキャン完了' }).waitFor();
    const safe = page.locator('#recs .rec').filter({ hasText: 'Next.js build output' }).getByRole('checkbox');
    await safe.waitFor();
    check(!await safe.isChecked(), 'A verified but unselected map item entered the cleanup basket');

    const search = page.locator('#search');
    await search.fill('take-1.mov');
    await page.locator('#list tr').filter({ hasText: file }).getByRole('checkbox').check();
    await page.locator('#sel-summary', { hasText: '1 件選択' }).waitFor();

    // Search the exact checkout so opening its parent collection cannot preload the inventory.
    await search.fill('nested-catalog');
    const searchResult = page.locator('#list').getByRole('button', { name: worktree, exact: true });
    let releaseInventory;
    const inventoryGate = new Promise(resolve => { releaseInventory = resolve; });
    await page.route('**/api/tool-storage', async route => {
      await inventoryGate;
      await route.continue();
    }, { times: 1 });
    const inventoryRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/tool-storage');
    await searchResult.click();
    const drawer = page.locator('#drawer');
    await drawer.getByRole('heading', { name: 'nested-catalog', exact: true }).waitFor();
    await inventoryRequest;
    const add = drawer.getByRole('button', { name: '削除対象に追加', exact: true });
    check(await add.isDisabled(), 'The initial drawer allowed staging before the worktree inventory arrived');
    const tools = page.locator('#tool-dialog');
    check(!(await tools.isVisible()), 'Opening the exact checkout opened a separate inventory pane');
    await page.screenshot({ path: 'worktree-waiting-for-inventory.png' });
    releaseInventory();
    await drawer.getByText('node_modules/', { exact: true }).waitFor();
    await add.click();
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).waitFor();
    check(!(await tools.isVisible()) && !(await page.locator('#plan-dialog').isVisible()), 'Staging the exact checkout asked for another dialog');
    await page.screenshot({ path: 'worktree-staged-from-drawer.png' });
    await drawer.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.locator('#developer-storage').click();
    const checkout = tools.getByRole('checkbox', { name: /\/nested-catalog$/ });
    const otherCheckout = tools.getByRole('checkbox', { name: /\/untouched-checkout$/ });
    check(await checkout.isChecked(), 'The exact checkout staged in the map was not selected in the picker');
    check(!await otherCheckout.isChecked(), 'Selecting the exact checkout selected its sibling');

    await tools.getByRole('button', { name: 'Docker', exact: true }).click();
    await tools.getByRole('checkbox', { name: /test-worker/ }).check();
    await tools.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.locator('#sel-summary', { hasText: '3 件選択' }).waitFor();
  }, { url: bridge.viewerUrl, file, worktree });

  const verifyManifest = async (page, { paths, confirm }) => {
    await page.locator('#cleanup').click();
    const plan = page.getByRole('dialog', { name: '最終クリーンアップ一覧', exact: true });
    await plan.waitFor();
    const actual = (await plan.locator('tbody tr td:first-child').allTextContents()).sort();
    check(JSON.stringify(actual) === JSON.stringify(paths), 'Unexpected cleanup paths ' + JSON.stringify(actual));
    await plan.getByText('ゴミ箱に移動', { exact: true }).waitFor();
    await plan.getByText(/git worktree remove/).waitFor();
    await plan.getByText(/docker --context desktop-linux container rm/).waitFor();
    if (!confirm) await page.screenshot({ path: 'mixed-manifest.png' });
    await plan.getByRole('button', { name: confirm ? 'クリーンアップを確定' : 'キャンセル', exact: true }).click();
    await plan.waitFor({ state: 'hidden' });
    if (confirm) {
      await page.locator('#completion-summary', { hasText: '成功 3件' }).waitFor();
      await page.locator('#completion-summary').scrollIntoViewIfNeeded();
      await page.screenshot({ path: 'mixed-outcomes.png' });
    }
  };
  await browser(verifyManifest, { paths: selectedPaths, confirm: false });
  assert.equal(session.outcomes.length, 0);
  assert.deepEqual(engine.mutations, []);
  assert.ok((await fsp.stat(worktree)).isDirectory());
  assert.ok((await fsp.stat(file)).isFile());

  await browser(verifyManifest, { paths: selectedPaths, confirm: true });
  await session.running;

  // Assert
  assert.deepEqual(session.outcomes.map(outcome => outcome.path).sort(), selectedPaths);
  assert.deepEqual(session.outcomes.map(outcome => outcome.status), ['succeeded', 'succeeded', 'succeeded']);
  await assert.rejects(fsp.stat(file), { code: 'ENOENT' });
  await assert.rejects(fsp.stat(worktree), { code: 'ENOENT' });
  const trashed = session.outcomes.find(outcome => outcome.path === file);
  assert.equal(trashed.trashPath, path.join(fx.trash, 'disk-map-' + trashed.operationId, 'take-1.mov'));
  assert.equal((await fsp.stat(trashed.trashPath)).size, 500_000);
  assert.equal((await git('branch', '--list', 'nested-catalog')).stdout.trim(), 'nested-catalog');
  assert.ok((await fsp.stat(otherWorktree)).isDirectory());
  assert.equal((await fsp.stat(path.join(safeOutput, 'server', 'page.js'))).size, 40_000);
  assert.deepEqual(engine.mutations, [['container', 'rm', 'a'.repeat(64)]]);
  const verified = [
    'Cold exact worktree loads inventory without opening a second pane',
    'Exact worktree adds in the drawer and shares selection with the picker',
    'Final cancellation preserves the three staged targets',
    'Final confirmation processes exactly the staged file, worktree, and container',
  ];
  await fsp.writeFile(path.join(out, 'results.json'), JSON.stringify({
    fixtureOnly: true, passed: verified, outcomes: session.outcomes.map(({ path, status }) => ({ path, status })),
  }, null, 2) + '\n');
  console.log('Cold exact worktree, shared footer, exact mixed manifest, cancel and three fixture cleanup outcomes passed.');
} finally {
  if (recording) await cli('video-stop').catch(() => {});
  await cli('close').catch(() => {});
  clearInterval(session.timer);
  if (bridge) {
    await new Promise(resolve => {
      bridge.server.closeAllConnections();
      bridge.server.close(resolve);
    });
  }
  await fx.cleanup();
}
