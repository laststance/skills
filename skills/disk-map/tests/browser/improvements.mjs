#!/usr/bin/env node
// Recorded Japanese journeys through Playwright CLI on a disposable home/Trash.
// The controller is a fixture adapter, not evidence of a live host-agent round trip.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dockerFixture } from '../tool-storage-fixture.mjs';
import { startBridge } from '../../scripts/lib/bridge.mjs';
import { makeFixture, newSession, idFor, safeAssessment, reviewAssessment, fakeExec, writeBytes } from '../helpers.mjs';

const exec = promisify(execFile);
const skillDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.resolve(process.argv[2] ?? await fsp.mkdtemp(path.join(os.tmpdir(), 'disk-map-ui-')));
await fsp.mkdir(out, { recursive: true });
const fx = await makeFixture();
const storage = path.join(fx.home, '.lume');
const guest = path.join(storage, 'codebook-qa');
const retainedRecording = path.join(fx.home, 'Movies', 'reference-demo', 'reference.mov');
const vm = { name: 'codebook-qa', locationName: storage, status: 'stopped', savedState: false, provisioningOperation: null };
const dockerEngine = dockerFixture();
const session = await newSession(fx, { locale: 'ja', exec: fakeExec({ tools: { '/fixture/docker': dockerEngine.exec, '/fixture/lume': () => ({
  code: 0, stdout: JSON.stringify([vm]),
}) } }) });
session.cli = { docker: { exe: '/fixture/docker' }, lume: { exe: '/fixture/lume' } };
const browserName = `diskmap-${path.basename(fx.base).slice(-6)}`;
const cliFile = path.join(fx.base, 'session.json');
const steps = [];
let bridge;
let recording = false;

/** Run one CLI browser command, failing when its reported action failed.
 * Used by the recorded journey; output is kept private because bootstrap URLs carry a token.
 * @example
 * await browser('resize', '1440', '1000');
 */
async function browser(...args) {
  try {
    const { stdout } = await exec(process.env.DISK_MAP_PLAYWRIGHT_CLI ?? 'playwright-cli', [`-s=${browserName}`, ...args], { cwd: fx.base, timeout: 45_000, maxBuffer: 2 * 1024 * 1024 });
    if (/### Error|Error:|TimeoutError:/.test(stdout)) throw new Error(stdout);
    return stdout;
  } catch (error) {
    const output = error.stdout || error.stderr || error.message;
    throw new Error(output.split('### Error').at(-1).split('###')[0].replace(/#t=[^\s"']+/g, '#t=[redacted]').trim());
  }
}

/** Drive a named UI behavior and record its result for the regression report.
 * @example
 * await ui('opens the manifest', "await page.locator('#cleanup').click();");
 */
async function ui(name, code) {
  await browser('run-code', `async page => { ${code} }`);
  steps.push({ name, passed: true });
}

/** Call the real disk-map CLI against the fixture bridge, including nonzero pause status.
 * @example
 * const event = await agent('next', '--timeout', '1');
 */
async function agent(...args) {
  try {
    const result = await exec(process.execPath, [path.join(skillDir, 'scripts/disk-map.mjs'), ...args, '--session', cliFile]);
    return { code: 0, json: JSON.parse(result.stdout) };
  } catch (error) {
    if (!error.stdout) throw error;
    return { code: error.code, json: JSON.parse(error.stdout) };
  }
}

/** Acknowledge completion through the CLI so inactivity can subsequently pause.
 * @example
 * await acknowledgeCompletion('cleanup', 2);
 */
async function acknowledgeCompletion(operation, succeeded) {
  const event = await agent('next', '--timeout', '1');
  assert.equal(event.json.kind, 'operation-complete');
  assert.equal(event.json.payload.operation, operation);
  assert.equal(event.json.payload.counts.succeeded, succeeded);
  const file = path.join(fx.base, 'reply.json');
  await fsp.writeFile(file, JSON.stringify({ messageId: event.json.messageId, revision: event.json.payload.revision, text: `${succeeded}件の処理が完了しました。` }));
  assert.equal((await agent('respond', '--file', file)).json.ok, true);
}

try {
  // Arrange: only fixture files may be cleaned or restored.
  await writeBytes(path.join(guest, 'disk.img'), 20000);
  await writeBytes(path.join(guest, 'config.json'), 20);
  await writeBytes(retainedRecording, 120_000);
  const git = (...args) => exec('/usr/bin/git', ['-C', fx.project, ...args]);
  await git('add', '.gitignore', 'src');
  await git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
  const worktree = path.join(fx.home, '.codex', 'worktrees', 'catalog-search');
  await git('worktree', 'add', '-qb', 'catalog-search', worktree);
  await writeBytes(path.join(worktree, 'node_modules', 'fixture.js'), 150);
  const locked = path.join(fx.home, '.claude', 'worktrees', 'checkout-review');
  await git('worktree', 'add', '-qb', 'checkout-review', locked);
  await git('worktree', 'lock', locked);
  await session.startScan();
  const scan = await session.nextEvent(1);
  const build = idFor(session, path.join(fx.project, '.next'));
  const media = idFor(session, path.join(fx.home, 'Movies/old-demo'));
  const retain = idFor(session, path.dirname(retainedRecording));
  await session.assess({ scanId: session.scanId, revision: 0, messageId: scan.messageId, assessments: [
    { ...safeAssessment(build), purpose: '再生成できるビルド出力', reason: 'Gitの無視対象で、次回のビルド時に再生成されます。', consequences: ['次のビルドに時間がかかります。'] },
    { ...reviewAssessment(media), purpose: '確認用の録画', reason: '利用目的を確認する必要があります。', consequences: ['ゴミ箱を空にすると復元できません。'], question: 'この録画を残しますか？' },
    { ...reviewAssessment(retain), purpose: '保持を指定する録画', question: 'この参照用の録画を残しますか？' },
  ] });
  bridge = await startBridge(session, { assetsDir: path.join(skillDir, 'assets') });
  await fsp.writeFile(cliFile, JSON.stringify({ origin: bridge.origin, agentToken: bridge.agentToken }), { mode: 0o600 });
  await browser('open', bridge.viewerUrl);
  await browser('resize', '1440', '900');

  await ui('map and chat composer are both visible at launch and chat remains docked when the map pane scrolls', `
    for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      await page.locator('.map-workspace').evaluate(el => el.scrollTop = 0);
      const rects = await page.evaluate(() => {
        const rect = sel => document.querySelector(sel).getBoundingClientRect().toJSON();
        return { input: rect('#chat-input'), send: rect('#composer button[type=submit]'), map: rect('#map'), pane: rect('.map-workspace'), footer: rect('.footer') };
      });
      if (rects.input.top < 0 || rects.send.bottom > rects.footer.top + 1 || rects.footer.bottom > size.height + 1 || rects.map.top >= rects.pane.bottom) throw new Error('Map or composer outside first viewport ' + JSON.stringify(rects));
      await page.locator('.map-workspace').evaluate(el => el.scrollTop = el.scrollHeight);
      const after = await page.locator('#chat-input').boundingBox();
      if (Math.abs(after.y - rects.input.top) > 1) throw new Error('Scrolling the map moved the composer');
      await page.locator('.map-workspace').evaluate(el => el.scrollTop = 0);
      await page.screenshot({ path: ${JSON.stringify(out)} + '/first-view-' + size.width + '.png' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  `);
  // Record at one fixed viewport after the responsive screenshots have finished.
  await browser('video-start', path.join(out, 'improvements.webm'), '--size=1440x900', '--fps=25');
  recording = true;
  await ui('worktrees and Docker can be selected by group, reviewed together, and cancelled without touching either', `
    await page.locator('#developer-storage').click();
    const dialog = page.locator('#tool-dialog');
    await dialog.getByRole('checkbox', { name: /catalog-search/ }).waitFor();
    if (!await dialog.getByRole('checkbox', { name: /checkout-review/ }).isDisabled()) throw new Error('Locked worktree enabled');
    await dialog.locator('.tool-group').filter({ hasText: 'Codex' }).getByRole('button', { name: '選べる項目を一括選択' }).click();
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'worktrees-ja.png'))} });
    await page.locator('#docker-tab').click();
    await dialog.locator('.tool-group').filter({ hasText: 'test-worker' }).getByRole('button', { name: '選べる項目を一括選択' }).click();
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'docker-ja.png'))} });
    await dialog.getByRole('button', { name: '選択した 2 件を確認' }).click();
    const manifest = page.locator('#plan-dialog');
    await manifest.getByText(/git worktree remove/).waitFor();
    await manifest.getByText(/docker --context desktop-linux container rm/).waitFor();
    await manifest.getByText('一緒に削除する生成物：node_modules/').waitFor();
    if (await manifest.locator('[data-plan-entry], tbody tr').count() !== 2) throw new Error('Wrong confirmed scope');
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'tools-manifest-ja.png'))} });
    await manifest.getByRole('button', { name: 'キャンセル' }).click();
  `);
  assert.deepEqual(dockerEngine.mutations, []);
  assert.equal((await fsp.stat(worktree)).isDirectory(), true);
  const guestId = idFor(session, guest);
  await ui('attaching a guest preserves the draft and the user sends the question explicitly', `
    await page.locator('#search').fill('codebook-qa');
    await page.locator('#list').getByRole('button', { name: /codebook-qa$/ }).click();
    await page.getByRole('button', { name: '相談する', exact: true }).click();
    await page.locator('#composer .context-chip', { hasText: '~/.lume/codebook-qa' }).waitFor();
    if (await page.locator('#messages .msg.user').count()) throw new Error('The attachment sent an unsolicited question');
    await page.reload();
    await page.locator('#composer .context-chip', { hasText: '~/.lume/codebook-qa' }).waitFor();
    await page.locator('#chat-input').fill('この環境は削除できますか？');
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'attached-folder-ja.png'))} });
    const input = page.locator('#chat-input');
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
    await input.press('Shift+Enter');
    if (!(await input.inputValue()).includes('\\n') || await page.locator('#messages .msg.user').count()) throw new Error('IME or newline submitted the draft');
    await input.press('Enter');
    await page.locator('#messages .msg.user', { hasText: 'この環境は削除できますか？' }).waitFor();
  `);
  const attached = await session.nextEvent(1);
  assert.equal(attached.kind, 'context-changed');
  assert.deepEqual(attached.payload.context.map(ref => ref.path), [guest]);
  await session.respond({ messageId: attached.messageId, revision: 0, text: '相談対象を追加しました。' });
  const inquiry = await session.nextEvent(1);
  assert.equal(inquiry.kind, 'chat');
  assert.deepEqual(inquiry.payload.candidates.map(item => item.candidateId), [guestId]);
  const probe = await session.probeCandidate({ candidateId: guestId, revision: 0 });
  assert.equal(probe.readiness.ok, true);
  const question = 'この仮想マシン内だけにあるデータを今後も使いますか？';
  await session.assess({ scanId: session.scanId, revision: 0, assessments: [{ ...reviewAssessment(guestId), purpose: '停止中の仮想マシン', question, consequences: ['復元するまで仮想マシンを起動できません。'], evidence: probe.evidence }] });
  await session.respond({ messageId: inquiry.messageId, revision: 0, text: question, candidateIds: [guestId] });
  vm.status = 'running';
  await ui('a VM that starts after assessment stays out of cleanup and shows the current reason in its drawer', `
    await page.locator('#messages').getByRole('button', { name: 'codebook-qa', exact: true }).click();
    const drawer = page.locator('#drawer');
    await drawer.getByText('この仮想マシン内だけにあるデータを今後も使いますか？', { exact: true }).waitFor();
    const rejected = page.waitForResponse(response => new URL(response.url()).pathname === '/api/decisions');
    await drawer.getByRole('button', { name: '削除対象に追加', exact: true }).click();
    const response = await rejected;
    const result = await response.json();
    if (response.status() !== 200 || result.ok !== false || result.selected !== false) throw new Error('The live usage check allowed a running VM into cleanup');
    await drawer.getByText('仮想マシンが稼働中、準備中、休止中、または状態不明です。', { exact: true }).and(drawer.locator('#drawer-cleanup [role="status"]')).waitFor();
    await page.locator('#sel-summary', { hasText: '未選択' }).waitFor();
    if (!(await drawer.isVisible()) || await page.locator('#plan-dialog').isVisible()) throw new Error('A rejected selection moved into confirmation');
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'vm-running-stays-in-place-ja.png'))} });
    await drawer.getByRole('button', { name: '閉じる', exact: true }).click();
  `);
  assert.deepEqual(await fsp.readFile(path.join(guest, 'disk.img')), Buffer.alloc(20_000, 7));
  assert.deepEqual(session.outcomes, []);
  vm.status = 'stopped';

  await ui('Keep clears the basket and an assessed recording can only be re-added deliberately from its drawer', `
    const row = page.locator('#recs .rec').filter({ hasText: '保持を指定する録画' });
    await row.getByRole('button', { name: '保持を指定する録画', exact: true }).click();
    const drawer = page.locator('#drawer');
    const add = drawer.getByRole('button', { name: '削除対象に追加', exact: true });
    await add.click();
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).waitFor();
    await row.locator('input:checked').waitFor({ state: 'attached' });
    await drawer.getByRole('button', { name: '残す', exact: true }).click();
    await page.locator('#sel-summary', { hasText: '未選択' }).waitFor();
    if (await row.getByRole('checkbox').count()) throw new Error('A compact checkbox overrode the Keep decision');
    await add.click();
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).waitFor();
    await page.locator('#sel-summary', { hasText: '1 件選択' }).waitFor();
    await drawer.getByRole('button', { name: '残す', exact: true }).click();
    await page.locator('#sel-summary', { hasText: '未選択' }).waitFor();
    await drawer.getByRole('button', { name: '閉じる', exact: true }).click();
  `);
  assert.deepEqual(await fsp.readFile(retainedRecording), Buffer.alloc(120_000, 7));

  // Mirror a host question through the same CLI the live agent uses.
  const hostId = randomUUID();
  const hostFile = path.join(fx.base, 'host-question.json');
  await fsp.writeFile(hostFile, JSON.stringify({ scanId: session.scanId, revision: 0, messageId: hostId, text: '中に保存したデータはどうなりますか？' }));
  assert.deepEqual((await agent('host-chat', '--file', hostFile)).json.context.map(ref => ref.path), [guest]);
  const hostReply = '復元するまで、この仮想マシンの中に保存したデータにはアクセスできません。';
  const replyFile = path.join(fx.base, 'host-reply.json');
  await fsp.writeFile(replyFile, JSON.stringify({ messageId: hostId, revision: 0, text: hostReply }));
  assert.equal((await agent('respond', '--file', replyFile)).json.ok, true);
  await ui('the host-originated follow-up and identical answer appear in the same viewer transcript', `
    await page.locator('#messages .msg.user', { hasText: '中に保存したデータはどうなりますか？' }).locator('.context-chip').waitFor();
    await page.locator('#messages .msg.agent', { hasText: ${JSON.stringify(hostReply)} }).waitFor();
    await page.locator('#messages').scrollIntoViewIfNeeded();
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'shared-chat-ja.png'))} });
  `);

  // Act / Assert: clear affects question context only, never cleanup selection.
  await ui('Japanese question-clear preserves cleanup selection and files', `
    await page.locator('#status', { hasText: '読み取り専用スキャン完了' }).waitFor();
    const checkbox = page.locator('#recs .rec', { hasText: '再生成できるビルド出力' }).getByRole('checkbox');
    await checkbox.check();
    await page.locator('#sel-summary', { hasText: '1 件選択' }).waitFor();
    await page.getByRole('button', { name: '再生成できるビルド出力', exact: true }).click();
    await page.getByRole('button', { name: '相談する', exact: true }).click();
    await page.getByRole('button', { name: '質問対象を解除', exact: true }).click();
    await page.locator('#context').waitFor({ state: 'hidden' });
    if (!await checkbox.isChecked()) throw new Error('Cleanup selection was cleared');
  `);
  assert.equal((await fsp.stat(path.join(fx.project, '.next/server/page.js'))).size, 40_000);

  // Acknowledge both composer changes; neither is a question or cleanup decision.
  for (const count of [2, 0]) {
    const event = await session.nextEvent(1);
    assert.equal(event.kind, 'context-changed');
    assert.equal(event.payload.context.length, count);
    await session.respond({ messageId: event.messageId, revision: 0, text: '相談対象を更新しました。' });
  }
  await ui('an assessed recording is staged in the normal drawer without confirmation', `
    await page.locator('#recs .rec', { hasText: '確認用の録画' }).getByRole('button', { name: '確認用の録画', exact: true }).click();
    const drawer = page.locator('#drawer');
    await drawer.getByRole('button', { name: '削除対象に追加', exact: true }).click();
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).waitFor();
    await page.locator('#sel-summary', { hasText: '2 件選択' }).waitFor();
    if (await page.locator('dialog[open]').count() !== 1 || !await drawer.isVisible()) throw new Error('Staging asked for an extra confirmation');
    await drawer.getByRole('button', { name: '閉じる', exact: true }).click();
  `);
  assert.deepEqual(await fsp.readFile(path.join(fx.home, 'Movies/old-demo/take-1.mov')), Buffer.alloc(500_000, 7));
  assert.deepEqual(await fsp.readdir(fx.trash), []);
  assert.deepEqual(session.outcomes, []);
  await ui('the final manifest confirms exactly the two chosen cleanup targets', `
    await page.locator('#cleanup').click();
    const plan = page.locator('#plan-dialog');
    await plan.getByText(${JSON.stringify(path.join(fx.project, '.next'))}, { exact: true }).waitFor();
    await plan.getByText(${JSON.stringify(path.join(fx.home, 'Movies', 'old-demo'))}, { exact: true }).waitFor();
    if (await plan.locator('tbody tr').count() !== 2) throw new Error('The final plan included another path');
    await plan.getByRole('button', { name: 'クリーンアップを確定', exact: true }).click();
    await page.locator('#completion-summary', { hasText: '成功 2件' }).waitFor();
    await page.locator('#completion-actions').scrollIntoViewIfNeeded();
    if (!(await page.getByRole('button', { name: '続けて調べる', exact: true }).isVisible())) throw new Error('Continue missing');
    if (!(await page.locator('#finish').isVisible())) throw new Error('Finish missing');
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'completed-ja.png'))} });
  `);
  await acknowledgeCompletion('cleanup', 2);
  assert.deepEqual(session.outcomes.map(item => item.path).sort(), [
    path.join(fx.home, 'Movies', 'old-demo'), path.join(fx.project, '.next'),
  ]);
  assert.deepEqual(await fsp.readFile(retainedRecording), Buffer.alloc(120_000, 7));

  await ui('Continue focuses search and Restore opens an exact restore manifest', `
    await page.getByRole('button', { name: '続けて調べる', exact: true }).click();
    if (!(await page.locator('#search').evaluate(el => el === document.activeElement))) throw new Error('Search not focused');
    await page.locator('#restore-trash').click();
    await page.locator('#plan-dialog').getByRole('button', { name: '復元', exact: true }).click();
    await page.locator('#completion-summary', { hasText: '成功 1件' }).waitFor();
    await page.locator('#outcomes', { hasText: '元の場所へ復元しました。' }).waitFor();
  `);
  await acknowledgeCompletion('restore', 1);
  assert.equal((await fsp.stat(path.join(fx.home, 'Movies/old-demo/take-1.mov'))).size, 500_000);

  await ui('a stopped VM is staged without a dialog and remains intact before confirmation', `
    await page.locator('#recs .rec', { hasText: '停止中の仮想マシン' }).getByRole('button', { name: '停止中の仮想マシン', exact: true }).click();
    const drawer = page.locator('#drawer');
    await drawer.getByRole('button', { name: '削除対象に追加', exact: true }).click();
    await drawer.getByRole('button', { name: '削除対象から外す', exact: true }).waitFor();
    await page.locator('#sel-summary', { hasText: '1 件選択' }).waitFor();
    if (await page.locator('dialog[open]').count() !== 1 || !await drawer.isVisible()) throw new Error('VM staging asked for an extra confirmation');
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'vm-added-without-confirmation-ja.png'))} });
    await drawer.getByRole('button', { name: '閉じる', exact: true }).click();
  `);
  assert.deepEqual(await fsp.readFile(path.join(guest, 'disk.img')), Buffer.alloc(20_000, 7));

  await ui('the stopped VM enters one exact restorable Trash manifest', `
    await page.locator('#cleanup').click();
    const plan = page.locator('#plan-dialog');
    await plan.getByText(${JSON.stringify(guest)}, { exact: true }).waitFor();
    await plan.getByText('ゴミ箱から復元可能', { exact: true }).waitFor();
    if (await plan.locator('tbody tr').count() !== 1) throw new Error('The VM confirmation included another path');
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'vm-manifest-ja.png'))} });
    await plan.getByRole('button', { name: 'クリーンアップを確定', exact: true }).click();
    await page.locator('#outcomes .outcome').first().getByRole('button', { name: '復元', exact: true }).waitFor();
  `);
  await acknowledgeCompletion('cleanup', 1);
  assert.equal(session.outcomes.at(-1).path, guest);
  assert.deepEqual(await fsp.readFile(path.join(session.outcomes.at(-1).trashPath, 'disk.img')), Buffer.alloc(20_000, 7));
  await assert.rejects(fsp.access(guest), { code: 'ENOENT' });
  assert.deepEqual(await fsp.readFile(retainedRecording), Buffer.alloc(120_000, 7));
  await ui('restoring the reviewed VM brings back its entire fixture bundle', `
    await page.locator('#restore-trash').click();
    await page.locator('#plan-dialog').getByRole('button', { name: '復元', exact: true }).click();
    await page.locator('#outcomes .outcome').first().getByText('元の場所へ復元しました。').waitFor();
  `);
  await acknowledgeCompletion('restore', 1);
  assert.equal((await fsp.stat(path.join(guest, 'disk.img'))).size, 20000);

  // Advance only the fixture's activity timestamp, using the production three-minute threshold.
  session.lastViewerActivity = Date.now() - 181_000;
  session.tick();
  const paused = await agent('next', '--timeout', '1');
  assert.equal(paused.code, 6);
  assert.equal(paused.json.type, 'session-paused');
  await ui('Inactivity shows a read-only Japanese pause and explicit resume restores investigation', `
    await page.locator('#resume').waitFor();
    if (!(await page.locator('#chat-input').isDisabled())) throw new Error('Paused chat accepts input');
    if (!(await page.locator('#cleanup').isDisabled())) throw new Error('Paused cleanup enabled');
    await page.locator('#resume').scrollIntoViewIfNeeded();
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'paused-ja.png'))} });
    await page.locator('#resume').click();
    await page.locator('#resume').waitFor({ state: 'hidden' });
  `);
  assert.equal((await agent('next', '--timeout', '1')).json.type, 'idle');

  await ui('Save report and end disables live actions and retains the Japanese report', `
    await page.locator('#finish').click();
    await page.locator('#status', { hasText: 'セッション終了' }).waitFor();
    await page.getByRole('link', { name: 'HTML レポートをダウンロード' }).waitFor();
    if (!(await page.locator('#chat-input').isDisabled())) throw new Error('Ended chat accepts input');
    await page.locator('#status').scrollIntoViewIfNeeded();
    await page.screenshot({ path: ${JSON.stringify(path.join(out, 'ended-ja.png'))} });
  `);
  assert.equal((await agent('next', '--timeout', '1')).json.kind, 'session-ended');
  const report = await fsp.readFile(session.reports.snapshot, 'utf8');
  assert.match(report, /ディスクマップのレポート/);
  assert.doesNotMatch(report, /<script|NaN/);
  await fsp.copyFile(session.reports.snapshot, path.join(out, 'fixture-report-ja.html'));
  await browser('video-stop');
  recording = false;
  const consoleOutput = await browser('console', 'error');
  assert.doesNotMatch(consoleOutput, /\[ERROR\]/);
  await fsp.writeFile(path.join(out, 'results.json'), JSON.stringify({ passed: steps.length, steps, fixtureOnly: true, video: 'improvements.webm' }, null, 2));
  console.log(JSON.stringify({ passed: steps.length, out }));
} finally {
  // Close only this fixture's browser and server, including on a failed assertion.
  if (recording) await browser('video-stop').catch(() => {});
  await browser('close').catch(() => {});
  clearInterval(session.timer);
  if (session.running) await session.running;
  if (session.pauseReport) await session.pauseReport;
  bridge?.server.closeAllConnections();
  bridge?.server.close();
  await fx.cleanup();
}
