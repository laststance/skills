// Run with: node tests/browser/map-selection.mjs [absolute-output-dir]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startBridge } from '../../scripts/lib/bridge.mjs';
import { idFor, makeFixture, newSession, safeAssessment, writeBytes } from '../helpers.mjs';

const exec = promisify(execFile);
const out = path.resolve(process.argv[2] ?? await fsp.mkdtemp(path.join(os.tmpdir(), 'disk-map-selection-')));
await fsp.mkdir(out, { recursive: true });
const fx = await makeFixture();
const name = 'diskmap-selection-' + randomUUID().slice(0, 8);
const browser = async (...args) => {
  try {
    const { stdout } = await exec(process.env.DISK_MAP_PLAYWRIGHT_CLI ?? 'playwright-cli', ['-s=' + name, ...args], { cwd: out, timeout: 45_000 });
    if (stdout.includes('### Error')) throw new Error(stdout);
  } catch (error) {
    const output = error.stdout || error.stderr || error.message;
    throw new Error(output.split('### Error').at(-1).split('###')[0].replace(/#t=[^\s"']+/g, '#t=[redacted]').trim());
  }
};
const ui = (action, input) => browser('run-code', `async page => await (${action})(page, ${JSON.stringify(input)})`);

const target = path.join(fx.home, 'Downloads', 'old-demos');
const recordingFile = path.join(target, 'draft.mov');
const sibling = path.join(fx.home, 'Downloads', 'keep-this.mov');
const worktree = path.join(fx.home, '.codex', 'worktrees', 'fixture-checkout');
const collection = path.dirname(worktree);
const ignoredCheckout = path.join(collection, 'review-output');
const dirtyCheckout = path.join(collection, 'unfinished');
const outsideCheckout = path.join(fx.home, '.codex', 'worktrees-old', 'other-checkout');
const outputFile = path.join(fx.project, '.next', 'server', 'page.js');
let session;
let bridge;
let recording = false;
try {
  // Arrange
  await writeBytes(recordingFile, 8_000_000);
  await writeBytes(sibling, 1_000_000);
  const git = (...args) => exec('/usr/bin/git', ['-C', fx.project, ...args]);
  await fsp.appendFile(path.join(fx.project, '.gitignore'), 'dist/\n');
  await git('add', '.gitignore', 'src');
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial');
  await git('worktree', 'add', '-qb', 'fixture-checkout', worktree);
  await writeBytes(path.join(worktree, 'node_modules', 'build-output.js'), 2_000_000);
  for (const checkout of [ignoredCheckout, dirtyCheckout, outsideCheckout]) {
    await git('worktree', 'add', '-qb', path.basename(checkout), checkout);
  }
  await writeBytes(path.join(ignoredCheckout, 'dist', 'bundle.js'), 24_000);
  await writeBytes(path.join(dirtyCheckout, 'draft.txt'), 10_000);
  await fsp.chmod(collection, 0o750);

  session = await newSession(fx, { locale: 'ja' });
  await session.startScan();
  const cache = idFor(session, path.join(fx.project, '.next'));
  await session.assess({ scanId: session.scanId, revision: 0, assessments: [safeAssessment(cache)] });
  session.agent.leaseUntil = 0;
  session.tick();
  assert.equal(session.agentStatus().connected, false);
  bridge = await startBridge(session, { assetsDir: fileURLToPath(new URL('../../assets/', import.meta.url)) });

  await browser('open', '--browser=chrome');
  await browser('resize', '1280', '900');
  await browser('video-start', 'map-selection.webm', '--size=1280x900');
  recording = true;

  // Act
  await ui(async (page, url) => {
    await page.goto(url);
    page.setDefaultTimeout(7000);
    const map = page.locator('#map');
    const drawer = page.locator('#drawer');
    await map.getByRole('button', { name: /^worktrees,/ }).click({ position: { x: 10, y: 10 } });
    await drawer.getByText('0750  rwxr-x---', { exact: true }).waitFor();
    await drawer.getByText('権限なし', { exact: true }).waitFor();
    if (await drawer.getByText('評価', { exact: true }).count()) throw new Error('Cleanup policy is still labeled as file permissions.');
    await drawer.getByText('選択中 0 件 · 追加できる worktree 2 件 · 対象外 1 件', { exact: true }).waitFor();
    await drawer.getByText('対象外の 1 件とその理由').click();
    await drawer.getByText('unfinished', { exact: true }).waitFor();
    await drawer.getByText('worktree と一緒に削除されるファイル').click();
    await drawer.getByText('review-output/dist/', { exact: true }).waitFor();
    if (await page.getByRole('group', { name: 'Color mode' }).count()) throw new Error('The category/cleanup switch is still present.');
    await page.screenshot({ path: 'worktree-collection-permissions.png' });
    await drawer.getByRole('button', { name: '削除対象に追加', exact: true }).click();
    await page.locator('#sel-summary', { hasText: '2 件選択' }).waitFor();
    await drawer.getByText('選択中 2 件 · 追加できる worktree 2 件 · 対象外 1 件', { exact: true }).waitFor();
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).click();
    await page.locator('#sel-summary', { hasText: '未選択' }).waitFor();
    await drawer.getByRole('button', { name: '個別の worktree を選ぶ', exact: true }).click();
    await page.locator('#tool-dialog').getByRole('checkbox', { name: /\/fixture-checkout$/ }).waitFor();
    await page.keyboard.press('Escape');

    const safe = page.locator('#recs .rec').filter({ hasText: 'Next.js build output' });
    await safe.getByRole('button', { name: 'Next.js build output', exact: true }).click();
    await drawer.getByRole('button', { name: '削除対象に追加', exact: true }).click();
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).waitFor();
    await safe.locator('input:checked').waitFor({ state: 'attached' });
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).click();
    await safe.locator('input:not(:checked)').waitFor({ state: 'attached' });
    await drawer.getByRole('button', { name: '削除対象に追加', exact: true }).waitFor();
    await drawer.getByRole('button', { name: '閉じる', exact: true }).click();

    await map.getByRole('button', { name: /^old-demos,/ }).click({ position: { x: 10, y: 10 } });
    const add = drawer.getByRole('button', { name: '削除対象に追加', exact: true });
    await add.waitFor();
    const bounds = await add.boundingBox();
    if (!bounds || bounds.y + bounds.height > 900) throw new Error('The drawer selection is outside the first view.');
    await add.click();
    await page.locator('#sel-summary', { hasText: '1 件選択' }).waitFor();
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).waitFor();
    if (await page.locator('#review-dialog').isVisible() || await page.locator('#plan-dialog').isVisible()) throw new Error('Adding a folder asked for removal confirmation.');
    await page.screenshot({ path: 'folder-added-without-confirmation.png' });
    await drawer.getByRole('button', { name: '閉じる', exact: true }).click();
  }, bridge.viewerUrl);
  assert.deepEqual(await fsp.readFile(recordingFile), Buffer.alloc(8_000_000, 7));
  assert.deepEqual(await fsp.readFile(outputFile), Buffer.alloc(40_000, 7));
  assert.deepEqual(session.outcomes, []);
  assert.deepEqual(await fsp.readdir(fx.trash), []);

  await ui(async (page, targetPath) => {
    const map = page.locator('#map');
    const drawer = page.locator('#drawer');
    await map.getByRole('button', { name: /^Downloads,/ }).click({ position: { x: 10, y: 10 } });
    await drawer.getByRole('button', { name: 'フォルダを開く', exact: true }).click();
    const listCheck = page.locator('#list').getByRole('checkbox', { name: 'old-demos を削除する', exact: true });
    if (!await listCheck.isChecked()) throw new Error('The selected checkbox did not propagate to the folder list.');
    await listCheck.uncheck();
    await page.locator('#sel-summary', { hasText: '未選択' }).waitFor();
    const mapCheck = map.getByRole('checkbox', { name: 'old-demos を削除する', exact: true });
    if (await mapCheck.isChecked()) throw new Error('Unchecking the list did not update the map.');
    await mapCheck.check();
    await page.locator('#sel-summary', { hasText: '1 件選択' }).waitFor();
    await page.locator('#cleanup').click();
    const plan = page.locator('#plan-dialog');
    await plan.getByText(targetPath, { exact: true }).waitFor();
    if (await plan.locator('tbody tr').count() !== 1) throw new Error('The manifest contains an unchecked item.');
    await plan.getByText('ゴミ箱から復元可能', { exact: true }).waitFor();
    await page.screenshot({ path: 'exact-manifest.png' });
    await plan.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await plan.waitFor({ state: 'hidden' });
  }, target);
  assert.deepEqual(await fsp.readFile(recordingFile), Buffer.alloc(8_000_000, 7));
  assert.deepEqual(await fsp.readFile(sibling), Buffer.alloc(1_000_000, 7));
  assert.deepEqual(session.outcomes, []);
  assert.deepEqual(await fsp.readdir(fx.trash), []);

  await ui(async (page, targetPath) => {
    await page.locator('#cleanup').click();
    const plan = page.locator('#plan-dialog');
    await plan.getByText(targetPath, { exact: true }).waitFor();
    if (await plan.locator('tbody tr').count() !== 1) throw new Error('The confirmed manifest contains another path.');
    await plan.getByRole('button', { name: 'クリーンアップを確定', exact: true }).click();
    await page.locator('#completion-summary', { hasText: '成功 1件' }).waitFor();
  }, target);

  // Assert
  assert.equal(session.outcomes.length, 1);
  assert.equal(session.outcomes[0].path, target);
  assert.equal(session.outcomes[0].operation, 'trash');
  assert.deepEqual(await fsp.readFile(path.join(session.outcomes[0].trashPath, 'draft.mov')), Buffer.alloc(8_000_000, 7));
  await assert.rejects(fsp.access(target), { code: 'ENOENT' });
  assert.deepEqual(await fsp.readFile(sibling), Buffer.alloc(1_000_000, 7));
  assert.deepEqual(await fsp.readFile(outputFile), Buffer.alloc(40_000, 7));
  await fsp.access(path.join(worktree, '.git'));
  // Act: confirm the same collection from search after the ordinary cleanup changed the revision.
  await ui(async (page, { collection, worktree, ignoredCheckout }) => {
    await page.locator('#search').fill('worktrees');
    await page.locator('#list').getByRole('button', { name: collection, exact: true }).click();
    const drawer = page.locator('#drawer');
    await drawer.getByRole('button', { name: '削除対象に追加', exact: true }).click();
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).waitFor();
    await drawer.getByRole('button', { name: '閉じる', exact: true }).click();
    await page.locator('#cleanup').click();
    const plan = page.locator('#plan-dialog');
    await plan.getByText(worktree, { exact: true }).waitFor();
    await plan.getByText(ignoredCheckout, { exact: true }).waitFor();
    if (await plan.locator('tbody tr').count() !== 2) throw new Error('The collection included an ineligible checkout or its parent.');
    await plan.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await page.locator('#sel-summary', { hasText: '2 件選択' }).waitFor();
    await page.locator('#cleanup').click();
    await plan.getByRole('button', { name: 'クリーンアップを確定', exact: true }).click();
    await page.locator('#completion-summary', { hasText: '成功 2件' }).waitFor();
  }, { collection, worktree, ignoredCheckout });
  // Assert: only the two exact checkouts in the confirmed manifest were removed; Git kept their branches.
  assert.deepEqual(session.outcomes.slice(1).map(row => row.path).sort(), [worktree, ignoredCheckout].sort());
  for (const checkout of [worktree, ignoredCheckout]) {
    await assert.rejects(fsp.access(checkout), { code: 'ENOENT' });
    await git('show-ref', '--verify', 'refs/heads/' + path.basename(checkout));
  }
  await fsp.access(path.join(dirtyCheckout, 'draft.txt'));
  await fsp.access(path.join(outsideCheckout, '.git'));
  await browser('video-stop');
  recording = false;
  console.log('PASS: POSIX permissions, scoped worktree add/remove and exact confirmed cleanup, folder staging and Trash');
} finally {
  if (recording) await browser('video-stop').catch(() => {});
  await browser('close').catch(() => {});
  bridge?.server.close();
  if (session) clearInterval(session.timer);
  await fx.cleanup();
}
