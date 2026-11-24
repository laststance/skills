// Run with: node tests/browser/worktree-review.mjs [absolute-output-dir]
// Uses the Playwright CLI, real loopback bridge and disposable registered worktrees.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startBridge } from '../../scripts/lib/bridge.mjs';
import { runFixed } from '../../scripts/lib/util.mjs';
import { fakeExec, makeFixture, newSession } from '../helpers.mjs';
import { dockerFixture } from '../tool-storage-fixture.mjs';

const out = path.resolve(process.argv[2] ?? await fsp.mkdtemp(path.join(os.tmpdir(), 'worktree-browser-')));
await fsp.mkdir(out, { recursive: true });
const fx = await makeFixture();
const cliName = 'worktree-review-' + randomUUID().slice(0, 8);
const execute = promisify(execFile);

const cli = async (...args) => {
  const { stdout } = await execute('playwright-cli', ['-s=' + cliName, ...args], { cwd: out, timeout: 45_000 });
  if (stdout.includes('### Error')) throw new Error(stdout.split('### Error').at(-1).trim());
};
const browser = (action, arg) => cli('run-code', `async page => {
  const row = name => page.locator('[data-tool-index]').filter({ has: page.getByRole('checkbox', { name: new RegExp('/' + name + '$') }) });
  const checkbox = name => row(name).getByRole('checkbox');
  const check = (value, message) => { if (!value) throw new Error(message); };
  await (${action})(page, ${JSON.stringify(arg)});
}`);

async function createWorktree(name, file) {
  const target = path.join(fx.home, '.codex', 'worktrees', name);
  const add = await runFixed('/usr/bin/git', ['-C', fx.project, 'worktree', 'add', '-qb', name, target]);
  assert.equal(add.code, 0, add.stderr);
  if (file) await fsp.writeFile(path.join(target, file), 'disposable demo');
  return target;
}

let session;
let bridge;
let agent;
try {
  // Arrange
  await fsp.appendFile(path.join(fx.project, '.gitignore'), 'demo-cache.txt\n.env\n');
  for (const args of [['add', '.gitignore', 'src'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'initial']]) {
    const git = await runFixed('/usr/bin/git', ['-C', fx.project, ...args]);
    assert.equal(git.code, 0, git.stderr);
  }
  const remove = await createWorktree('remove-me', 'demo-cache.txt');
  const keep = await createWorktree('keep-me', 'demo-cache.txt');
  const stale = await createWorktree('changed-after-review', 'demo-cache.txt');
  const dirty = await createWorktree('has-local-work', 'untracked.txt');
  const protectedTree = await createWorktree('contains-settings', '.env');
  const clean = await createWorktree('already-clean');
  const vendorPath = 'node_modules/.pnpm/app-builder-lib@26.18.0/node_modules/app-builder-lib/certs/root_certs.keychain';
  const modifiedVendor = await createWorktree('modified-vendor-keychain');
  await fsp.mkdir(path.dirname(path.join(modifiedVendor, vendorPath)), { recursive: true });
  await fsp.writeFile(path.join(modifiedVendor, vendorPath), Buffer.alloc(24440));
  const publicKeychain = process.env.DISK_MAP_VENDOR_TEST_KEYCHAIN;
  const verifiedVendor = publicKeychain ? await createWorktree('public-vendor-keychain') : null;
  if (verifiedVendor) {
    await fsp.mkdir(path.dirname(path.join(verifiedVendor, vendorPath)), { recursive: true });
    await fsp.copyFile(publicKeychain, path.join(verifiedVendor, vendorPath));
  }
  const engine = dockerFixture();
  session = await newSession(fx, { locale: 'ja', exec: fakeExec({ tools: { '/fixture/docker': engine.exec } }) });
  bridge = await startBridge(session, { assetsDir: fileURLToPath(new URL('../../assets/', import.meta.url)) });
  agent = async (route, body) => {
    const request = await fetch(bridge.origin + '/agent/' + route, {
      headers: { Authorization: 'Bearer ' + bridge.agentToken, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    const json = await request.json();
    assert.equal(request.status, 200, JSON.stringify(json));
    return json;
  };
  await session.startScan();
  session.cli.docker = { exe: '/fixture/docker' };
  const scan = await agent('next?timeout=2');
  assert.equal(scan.kind, 'scan-complete');
  await session.mailbox.answer(scan.messageId);

  await cli('open', '--browser=chromium');
  await cli('resize', '1280', '900');
  await cli('video-start', 'worktree-review.webm', '--size=1280x900', '--cursor');
  await browser(async (page, { url, hasVerifiedVendor, vendorPath }) => {
    await page.goto(url);
    await page.getByRole('button', { name: 'Worktree・Docker の整理', exact: true }).click();
    await row('remove-me').getByText('残っているパス（1 件）').click();
    await row('remove-me').getByText('!! demo-cache.txt', { exact: true }).waitFor();
    await row('has-local-work').getByText('残っているパス（1 件）').click();
    await row('has-local-work').getByText('?? untracked.txt', { exact: true }).waitFor();
    await row('contains-settings').getByText('.env', { exact: true }).waitFor();
    await row('modified-vendor-keychain').getByText(vendorPath, { exact: true }).waitFor();
    for (const name of ['remove-me', 'keep-me', 'changed-after-review', 'has-local-work', 'contains-settings', 'modified-vendor-keychain']) {
      check(await checkbox(name).isDisabled(), name + ' was selectable before review');
    }
    check(await checkbox('already-clean').isEnabled(), 'Ordinary eligible worktree is disabled');
    if (hasVerifiedVendor) {
      check(await checkbox('public-vendor-keychain').isEnabled(), 'Published vendor keychain blocked the checkout');
      await row('public-vendor-keychain').getByText('一緒に削除する生成物：node_modules/', { exact: true }).waitFor();
      await checkbox('public-vendor-keychain').check();
      await page.screenshot({ path: 'worktree-vendor-evidence.png' });
      await checkbox('public-vendor-keychain').uncheck();
    }
    await row('has-local-work').getByRole('button', { name: /has-local-work をチャットに添付/ }).click();
    check(await page.locator('#context .context-chip:visible').count() === 1, 'Single blocked worktree did not attach by itself');
    check(await page.locator('#chat-input').evaluate(input => input === document.activeElement), 'Composer did not receive focus after attachment');
    check(await page.locator('#messages .msg').count() === 0, 'Staging sent an unsolicited message');
    await page.locator('#chat-input').fill('この worktree に残っているファイルを確認してください。');
    await page.locator('#composer button[type=submit]').click();
  }, { url: bridge.viewerUrl, hasVerifiedVendor: Boolean(verifiedVendor), vendorPath });

  const request = await agent('next?timeout=2');
  assert.equal(request.kind, 'chat');
  assert.equal(request.payload.text, 'この worktree に残っているファイルを確認してください。');
  assert.deepEqual(request.payload.worktrees.map(item => item.path), [dirty]);
  assert.deepEqual(request.payload.worktrees[0].residue, ['?? untracked.txt']);
  assert.ok(!JSON.stringify(request.payload).includes('disposable demo'));
  await agent('responses', { messageId: request.messageId, revision: 0, text: '未追跡ファイルがある worktree です。' });

  session.agent.leaseUntil = 0;
  session.tick();
  assert.equal(session.agentStatus().connected, false);

  // Act
  await browser(async (page, hasVerifiedVendor) => {
    await page.getByText('未追跡ファイルがある worktree です。').waitFor();
    check(await page.locator('#messages .msg.user .context-chip:visible').count() === 1, 'User message lost its worktree attachment');
    await page.getByRole('button', { name: 'Worktree・Docker の整理', exact: true }).click();
    for (const name of ['remove-me', 'changed-after-review', 'keep-me']) {
      const target = row(name);
      const summary = target.getByText('残っているパス（1 件）');
      if (await target.locator('details:not([open])').count()) await summary.click();
      await target.getByRole('button', { name: name === 'keep-me' ? '保持' : '削除対象に追加', exact: true }).click();
      await target.getByText(name === 'keep-me' ? '保持' : '確認済み・削除候補', { exact: true }).filter({ visible: true }).first().waitFor();
    }
    await row('remove-me').getByText('確認済み・削除候補', { exact: true }).waitFor();
    check(await checkbox('keep-me').isDisabled(), 'Keep became selectable');
    check(await checkbox('has-local-work').isDisabled(), 'Untracked local work became selectable');
    check(await checkbox('contains-settings').isDisabled(), 'Protected settings became selectable');
    await page.getByRole('button', { name: '選べる項目を一括選択', exact: true }).click();
    check(await checkbox('already-clean').isChecked(), 'Group toggle omitted an ordinary eligible worktree');
    check(await checkbox('remove-me').isChecked(), 'Group toggle omitted a reviewed eligible worktree');
    await checkbox('already-clean').uncheck();
    if (hasVerifiedVendor) await checkbox('public-vendor-keychain').uncheck();
    check(await checkbox('changed-after-review').isChecked(), 'Inline review did not select the worktree');
    await page.screenshot({ path: 'worktree-review-selected.png' });
  }, Boolean(verifiedVendor));
  await fsp.appendFile(path.join(stale, 'demo-cache.txt'), '\nnew state with a different review key');
  await browser(async page => {
    await page.getByRole('button', { name: '一覧を更新', exact: true }).click();
    await row('changed-after-review').getByText('要判断', { exact: true }).waitFor();
    check(await checkbox('changed-after-review').isDisabled(), 'A stale review remained eligible');
    check(!await checkbox('changed-after-review').isChecked(), 'A stale selection survived inventory refresh');
    check(await checkbox('remove-me').isChecked(), 'An unchanged reviewed selection was dropped');
    await page.getByRole('button', { name: 'Docker', exact: true }).click();
    await page.getByText('コンテナがこのイメージを参照しています。').waitFor();
    for (const group of await page.locator('.tool-group').all()) {
      await group.getByRole('button', { name: '選べる項目を一括選択', exact: true }).click();
    }
    await page.getByRole('button', { name: '選択した 5 件を確認', exact: true }).click();
    const plan = page.getByRole('dialog', { name: '最終クリーンアップ一覧' });
    await plan.getByText('一緒に削除する確認済みの無視対象パス：demo-cache.txt', { exact: true }).waitFor();
    check(await plan.locator('tbody tr').count() === 5, 'Manifest includes an unselected resource');
    check((await plan.locator('tbody').innerText()).includes('/remove-me'), 'Manifest lost the explicitly reviewed checkout');
    for (const type of ['containers', 'networks', 'images', 'buildCache']) {
      check((await plan.locator('tbody').innerText()).includes('/' + type + '/'), 'Missing selected Docker resource: ' + type);
    }
    await page.screenshot({ path: 'worktree-review-plan.png' });
    await plan.getByRole('button', { name: 'キャンセル', exact: true }).click();
    await plan.waitFor({ state: 'hidden' });
  });
  engine.state.offline = true;
  await browser(async page => {
    await page.getByRole('button', { name: 'Worktree・Docker の整理', exact: true }).click();
    await page.getByRole('button', { name: 'Docker', exact: true }).click();
    await page.getByRole('button', { name: '一覧を更新', exact: true }).click();
    await page.getByText('ローカルの Docker に接続できません。', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Git worktree', exact: true }).click();
    check(await checkbox('remove-me').isChecked(), 'Unavailable Docker cleared the worktree selection');
    await page.getByRole('button', { name: '選択した 1 件を確認', exact: true }).waitFor();
  });

  // Assert
  assert.equal(session.outcomes.length, 0);
  assert.deepEqual(engine.mutations, []);
  for (const target of [remove, keep, stale, dirty, protectedTree, clean, modifiedVendor, verifiedVendor].filter(Boolean)) assert.ok((await fsp.stat(target)).isDirectory());
  console.log('Inline worktree review and Docker selection, stale review, local-only manifest, cancel and offline fallback passed.');
} finally {
  await cli('video-stop').catch(() => {});
  await cli('close').catch(() => {});
  bridge?.server.close();
  clearInterval(session?.timer);
  await fx.cleanup();
}
