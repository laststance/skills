// Run with: env -u CODEX_THREAD_ID node tests/browser/chat-paths.mjs [absolute-output-dir]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startBridge } from '../../scripts/lib/bridge.mjs';
import { idFor, makeFixture, newSession, writeBytes } from '../helpers.mjs';

const out = path.resolve(process.argv[2] ?? await fsp.mkdtemp(path.join(os.tmpdir(), 'disk-map-chat-paths-')));
await fsp.mkdir(out, { recursive: true });
const fx = await makeFixture();
const session = await newSession(fx, { locale: 'ja' });
const execute = promisify(execFile);
const browserName = 'disk-map-paths-' + randomUUID().slice(0, 8);
let bridge;
let recording = false;

const cli = async (...args) => {
  const result = await execute(process.env.DISK_MAP_PLAYWRIGHT_CLI ?? 'playwright-cli',
    ['-s=' + browserName, ...args], { cwd: out, timeout: 45_000 }).catch(error => ({
      stdout: error.stdout ?? '', stderr: error.stderr ?? '', failed: error.code ?? error.signal,
    }));
  if (result.failed || result.stdout.includes('### Error')) {
    const report = result.stdout.includes('### Error') ? result.stdout.split('### Error').at(-1).trim() : result.stderr;
    throw new Error(report.replace(/#t=[^\s"']+/g, '#t=[redacted]') || `Playwright CLI failed at ${args[0]}`);
  }
};
const browser = (action, input) => cli('run-code', `async page => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  page.setDefaultTimeout(12_000);
  await (${action})(page, ${JSON.stringify(input)});
}`);

try {
  // Arrange: the real scan produces an absolute path with several long components.
  const leaf = 'final-preview';
  const target = path.join(fx.home, 'Documents', '映像制作の参照フォルダ',
    'nested-original-artwork-'.repeat(5), 'client-review-material-'.repeat(6), 'independent-film-export-'.repeat(6), leaf);
  await writeBytes(path.join(target, 'preview.mov'), 2_000_000);
  await session.startScan();
  const scan = await session.nextEvent(1);
  assert.equal(scan.kind, 'scan-complete');
  await session.mailbox.answer(scan.messageId);
  const candidateId = idFor(session, target);
  await session.editChatContext({ scanId: session.scanId, revision: 0, action: 'add', candidateId });
  const attached = await session.nextEvent(1);
  await session.respond({ messageId: attached.messageId, revision: 0, text: '対象を追加しました。' });
  bridge = await startBridge(session, { assetsDir: fileURLToPath(new URL('../../assets/', import.meta.url)) });
  await cli('open', '--browser=chromium');
  await cli('resize', '1440', '900');
  await browser(async (page, url) => {
    await page.goto(url);
    await page.locator('#context .context-chip').waitFor();
    await page.locator('#chat-input').fill('このフォルダを削除するとどうなりますか？');
    await page.locator('#chat-input').press('Enter');
    await page.locator('.msg.user').getByText('このフォルダを削除するとどうなりますか？').waitFor();
  }, bridge.viewerUrl);
  const question = await session.nextEvent(1);
  assert.equal(question.kind, 'chat');
  assert.deepEqual(question.payload.candidates.map(candidate => candidate.path), [target]);
  await session.respond({ messageId: question.messageId, revision: 0, candidateIds: [candidateId],
    text: '公開済みの確認用動画が1本あります。必要になった場合はゴミ箱から復元できます。' });

  // Act / Assert: both widths keep the conversation in view before and after checking the row.
  for (const { name, width, height } of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844 }]) {
    await cli('resize', String(width), String(height));
    await cli('video-start', `chat-paths-${name}.webm`, `--size=${width}x${height}`, '--cursor');
    recording = true;
    await browser(async (page, { target, leaf, name }) => {
      const panel = page.locator('.chat');
      const thread = panel.locator('.chat-thread');
      const finding = thread.locator('.chat-finding');
      const pathButton = finding.getByRole('button', { name: leaf, exact: true });
      const checkbox = finding.getByRole('checkbox', { name: leaf + ' を削除する', exact: true });
      await checkbox.waitFor();
      check(!await checkbox.isChecked(), 'An item was selected before confirmation');

      const measure = () => page.evaluate(() => {
        const overflow = ['.chat', '.chat-thread', '#messages', '#composer', '#context-text'].flatMap(selector => {
          const node = document.querySelector(selector);
          return node.scrollLeft !== 0 || node.scrollWidth > node.clientWidth + 1
            ? [{ selector, scrollLeft: node.scrollLeft, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }] : [];
        });
        const clipped = [...document.querySelectorAll('.msg, .chat-finding, .chat-finding-path, .context-chip, .chat-finding input')].flatMap(node => {
          const viewport = node.closest('.chat-thread, #context-text');
          const { left, right } = node.getBoundingClientRect();
          const edge = viewport.getBoundingClientRect().left + viewport.clientLeft;
          return left < edge - 1 || right > edge + viewport.clientWidth + 1 ? [node.className || node.tagName] : [];
        });
        return { overflow, clipped };
      });

      const before = await measure();
      await page.screenshot({ path: name + '-before.png' });
      await checkbox.check();
      await page.locator('#sel-summary', { hasText: '1 件選択' }).waitFor();
      const after = await measure();
      await page.screenshot({ path: name + '-checked.png' });
      check(!before.overflow.length && !before.clipped.length && !after.overflow.length && !after.clipped.length,
        'Horizontal clipping ' + name + ' ' + JSON.stringify({ before, after }));
      check(await checkbox.isChecked(), 'The chat lost the selected checkbox');

      for (const reference of [...await panel.locator('.context-chip').all(), pathButton]) {
        check(await reference.getAttribute('title') === target, 'A path label lost its full path');
        // Check the actual text box rather than merely finding the suffix in the DOM.
        check(await reference.evaluate((node, suffix) => {
          const label = node.querySelector('bdi');
          const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const end = walker.currentNode.textContent;
            if (!end.endsWith(suffix)) continue;
            const range = document.createRange();
            range.setStart(walker.currentNode, end.length - suffix.length);
            range.setEnd(walker.currentNode, end.length);
            const { left, right } = range.getBoundingClientRect();
            const bounds = label.getBoundingClientRect();
            return left >= bounds.left - 1 && right <= bounds.right + 1;
          }
          return false;
        }, leaf), 'A path label hid the folder name');
      }
      await pathButton.click();
      const drawerPath = page.locator('#drawer .drawer-path code');
      await drawerPath.waitFor();
      check(await drawerPath.textContent() === target, 'Opening the finding did not reveal its exact path');
      await page.locator('#drawer').getByRole('button', { name: '閉じる', exact: true }).click();
      await checkbox.uncheck();
      await page.locator('#sel-summary', { hasText: '未選択' }).waitFor();
    }, { target, leaf, name });
    await cli('video-stop');
    recording = false;
  }

  assert.equal(session.outcomes.length, 0);
  console.log('Long chat paths fit at desktop and mobile widths before and after selection, with full paths available.');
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
