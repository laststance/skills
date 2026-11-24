// Run with: env -u CODEX_THREAD_ID node tests/browser/chat-live.mjs /abs/path/to/output
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startBridge } from '../../scripts/lib/bridge.mjs';
import { idFor, makeFixture, newSession, safeAssessment } from '../helpers.mjs';

const out = path.resolve(process.argv[2] ?? await fsp.mkdtemp(path.join(os.tmpdir(), 'disk-map-chat-live-')));
await fsp.mkdir(out, { recursive: true });
const fx = await makeFixture();
const execute = promisify(execFile);
const browserName = 'disk-map-live-' + randomUUID().slice(0, 8);
const status = {
  sending: '送信中…', queued: 'ディスクマップで受け付け済み・Codex への配信待ち',
  claimed: 'Codex に届きました・回答待ち', working: 'エージェントが回答中',
  delayed: '進捗の更新待ち', lost: 'ディスクマップに接続できません',
  failed: 'メッセージを送信できませんでした', ready: 'メッセージを送れます',
};
const firstQuestion = 'このフォルダは削除できますか？';
const secondQuestion = '次のビルドには何が必要ですか？';
const executable = fileURLToPath(new URL('../../scripts/disk-map.mjs', import.meta.url));
const sessionFile = path.join(fx.base, 'chat-session.json');
const agent = async (command, args = []) => {
  const { stdout } = await execute(process.execPath, [executable, command, '--session', sessionFile, ...args]);
  return JSON.parse(stdout);
};
const publish = async (command, body) => {
  const file = path.join(fx.base, randomUUID() + '.json');
  await fsp.writeFile(file, JSON.stringify(body), { mode: 0o600 });
  return agent(command, ['--file', file]);
};
const cli = async (...args) => {
  try {
    const { stdout } = await execute('playwright-cli', ['-s=' + browserName, ...args], { cwd: out, timeout: 45_000 });
    if (stdout.includes('### Error')) throw new Error(stdout);
    return stdout;
  } catch (error) {
    const output = error.stdout || error.stderr || error.message;
    throw new Error(output.split('### Error').at(-1).replace(/#t=[^\s"']+/g, '#t=[redacted]').trim());
  }
};
const browser = (action, detail) => cli('run-code', `async page => {
  page.setDefaultTimeout(7000);
  const labels = ${JSON.stringify(status)};
  const phase = label => page.getByText(labels[label], { exact: true }).and(page.locator('#chat-progress-label')).waitFor();
  const editor = page.locator('#chat-input');
  const replies = page.locator('#messages .msg.agent');
  const check = (value, message) => { if (!value) throw new Error(message); };
  return await (${action})(page, ${JSON.stringify(detail)});
}`);

let session;
let bridge;
const heldStateReads = new Map();
const deliveryTimings = [];
let activeStateProof;

/** Publish through the real CLI while an authenticated browser state request is waiting. */
async function publishDuringStateWait(command, body) {
  const after = session.seq;
  await browser(async (page, { after, text, agent }) => {
    await page.evaluate(text => {
      window.fixtureReplyRenderedAt = new Promise(resolve => {
        const messages = document.getElementById('messages');
        const observer = new MutationObserver(() => {
          if (![...messages.querySelectorAll('.msg.agent')].some(message => message.textContent.includes(text))) return;
          observer.disconnect();
          // A second frame crosses the first rendering opportunity after inserting the text.
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(Date.now())));
        });
        observer.observe(messages, { childList: true, characterData: true, subtree: true });
      });
    }, text);
    await page.route('**/api/state?after=*', route => {
      // Only the already-held read may deliver new content during this assertion.
      const seq = Number(new URL(route.request().url()).searchParams.get('after'));
      if (seq <= after) return route.continue();
      return route.fulfill({ json: { seq, unchanged: true, agent, stateWait: true } });
    });
  }, { after, text: body.text, agent: session.agentStatus() });
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const held = heldStateReads.get(after);
    if (held && !held.response.headersSent && Date.now() - held.startedAt < 150) {
      const response = once(held.response, 'finish', { signal: AbortSignal.timeout(1500) }).then(() => Date.now());
      const result = await publish(command, body);
      activeStateProof = { command, releasedAt: await response };
      assert.equal(held.response.statusCode, 200);
      assert.ok(session.seq > after, 'The actual agent command did not change the viewer state');
      return result;
    }
    await delay(10);
  }
  throw new Error('The browser did not hold a state wait for the current revision');
}

/** Release the fixture's network gate after the in-place chat state is visible. */
async function releaseStateReads() {
  const output = await browser(async page => {
    const renderedAt = await page.evaluate(() => window.fixtureReplyRenderedAt);
    await page.unroute('**/api/state?after=*');
    return renderedAt;
  });
  const renderedAt = Number(/### Result\r?\n(\d+)/.exec(output)?.[1]);
  const { command, releasedAt } = activeStateProof;
  assert.ok(Number.isInteger(renderedAt) && renderedAt >= releasedAt, 'The held response and browser paint timestamps are out of order');
  deliveryTimings.push({ command, releasedAt, renderedAt, durationMs: renderedAt - releasedAt });
  await fsp.writeFile(path.join(out, 'state-wait-timings.json'), JSON.stringify({
    interval: 'Server response finish to the second animation frame after the expected browser text appears',
    samples: deliveryTimings,
  }, null, 2) + '\n');
}

try {
  // Arrange
  session = await newSession(fx, { locale: 'ja' });
  await session.startScan();
  bridge = await startBridge(session, { assetsDir: fileURLToPath(new URL('../../assets/', import.meta.url)) });
  bridge.server.on('request', (request, response) => {
    const url = new URL(request.url, bridge.origin);
    if (url.pathname !== '/api/state' || url.searchParams.get('waitMs') !== '900' || response.headersSent) return;
    const after = Number(url.searchParams.get('after'));
    const held = { response, startedAt: Date.now() };
    heldStateReads.set(after, held);
    response.once('close', () => {
      if (heldStateReads.get(after) === held) heldStateReads.delete(after);
    });
  });
  await fsp.writeFile(sessionFile, JSON.stringify({ origin: bridge.origin, agentToken: bridge.agentToken }), { mode: 0o600 });
  const scan = await agent('next', ['--timeout', '1']);
  await session.mailbox.answer(scan.messageId);
  const candidateId = idFor(session, path.join(fx.project, '.next'));
  await session.editChatContext({ scanId: session.scanId, revision: 0, action: 'add', candidateId });
  const attached = await agent('next', ['--timeout', '1']);
  await publish('respond', { messageId: attached.messageId, revision: 0, text: '相談対象を追加しました。' });
  await cli('open', '--browser=chromium');
  await cli('resize', '1280', '900');
  await cli('video-start', 'chat-live.webm', '--size=1280x900', '--cursor');

  // Act
  await browser(async (page, { url, text }) => {
    await page.goto(url);
    await phase('ready');
    let release;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/api/chat', async route => {
      await held;
      await route.continue();
    }, { times: 1 });
    await editor.fill(text);
    await editor.press('Enter');
    await phase('sending');
    const outgoing = page.locator('#messages .msg.user').filter({ hasText: text });
    await outgoing.waitFor();
    check(await outgoing.getAttribute('data-phase') === 'sending', 'The outgoing message was absent before POST completed');
    check(await page.locator('#chat-progress-elapsed').isVisible(), 'Elapsed time was absent during send');
    await page.screenshot({ path: '01-sending.png' });
    await page.waitForTimeout(1050);
    release();
    await phase('queued');
    check(await outgoing.count() === 1, 'The optimistic bubble was duplicated after server receipt');
    check(await replies.count() === 0, 'A queued message had simulated agent output');
    await page.screenshot({ path: '02-queued.png' });
  }, { url: bridge.viewerUrl, text: firstQuestion });

  const event = await agent('next', ['--timeout', '1']);
  assert.equal(event.payload.text, firstQuestion);
  assert.deepEqual(event.payload.candidates.map(candidate => candidate.candidateId), [candidateId]);
  await browser(async page => {
    await phase('claimed');
    check(await page.locator('#chat-progress-elapsed').isVisible(), 'Elapsed time disappeared on claim');
  });
  const identity = { messageId: event.messageId, revision: 0, delivery: event.delivery };
  const first = await publishDuringStateWait('progress', { ...identity, text: 'Git の管理対象か確認しています。' });
  await browser(async page => {
    await phase('working');
    const bubble = replies.filter({ hasText: 'Git の管理対象か確認しています。' });
    await bubble.waitFor();
    await bubble.evaluate(element => { window.originalChatReply = element; });
    check(await bubble.getAttribute('data-phase') === 'streaming', 'The first public progress did not open a live reply');
    const style = await page.locator('#chat-progress-label').evaluate(element => getComputedStyle(element, '::before').animationName);
    check(style === 'chat-activity', 'The working status has no visual motion');
    await page.screenshot({ path: '03-working.png' });
  });
  await releaseStateReads();

  const streamId = 'fixture-public-item';
  await publish('progress', { ...identity, streamId, sequence: 1, text: 'フォルダは Next.js の' });
  await browser(async page => {
    await replies.getByText('フォルダは Next.js の', { exact: true }).waitFor();
  });
  const nextProgress = await publish('progress', { ...identity, streamId, sequence: 2, text: 'フォルダは Next.js の生成物です。' });
  assert.equal(nextProgress.id, first.id);
  await browser(async page => {
    await replies.getByText('フォルダは Next.js の生成物です。', { exact: true }).waitFor();
    check(await replies.count() === 1 && await replies.evaluate(element => element === window.originalChatReply), 'Progress replaced the reply or added another bubble');
    check(await replies.getByText('フォルダは Next.js の', { exact: true }).count() === 0, 'Replacing a stream left its older text in the reply');
    await page.screenshot({ path: '04-stream-update.png' });
  });

  session.chat.find(message => message.id === event.messageId).workedAt = new Date(Date.now() - 31_000).toISOString();
  session.bump();
  await browser(async page => {
    await phase('delayed');
    check(await page.locator('#chat-progress-elapsed').isVisible(), 'A delayed reply hid elapsed time');
    await page.screenshot({ path: '05-delayed.png' });
    await page.route('**/api/state?after=*', async route => {
      if (await page.evaluate(() => window.restoreFixtureConnection === true)) await route.continue();
      else await route.abort();
    });
    await phase('lost');
    check(await replies.getByText('フォルダは Next.js の生成物です。', { exact: true }).isVisible(), 'A disconnection erased known public text');
    await page.screenshot({ path: '06-disconnected.png' });
    const reconnect = page.locator('#chat-resume');
    await reconnect.evaluate(button => button.addEventListener('click', () => { window.restoreFixtureConnection = true; }, { once: true, capture: true }));
    await reconnect.click();
    await phase('delayed');
    await page.unroute('**/api/state?after=*');
  });

  await publish('assess', { scanId: session.scanId, revision: 0, assessments: [{
    ...safeAssessment(candidateId), purpose: 'Next.js のビルド生成物', reason: '次のビルドで再生成されます。',
  }] });
  const final = await publishDuringStateWait('respond', { messageId: event.messageId, revision: 0, candidateIds: [candidateId], text: 'フォルダは Next.js の生成物です。次のビルドで再生成されます。' });
  assert.equal(final.id, first.id);
  await browser(async page => {
    await phase('ready');
    const finding = replies.locator('.chat-finding');
    const checkbox = finding.getByRole('checkbox');
    await checkbox.waitFor();
    check(await replies.evaluate(element => element === window.originalChatReply), 'The final answer replaced the live reply element');
    check(!(await page.locator('#chat-progress-elapsed').isVisible()), 'Elapsed time survived the final answer');
    check(await finding.getByText('Next.js のビルド生成物', { exact: true }).isVisible(), 'The consultation omitted purpose');
    check(await finding.getByText('削除対象に選択可能', { exact: true }).isVisible(), 'The consultation omitted its removal verdict');
    check(!await checkbox.isChecked(), 'A consultation selected a folder before the user chose it');
  });
  await releaseStateReads();
  await browser(async (page, candidateId) => {
    const checkbox = replies.locator('.chat-finding').getByRole('checkbox');
    await checkbox.check();
    await page.locator(`#recs [data-candidate="${candidateId}"] input:checked`).waitFor();
    await checkbox.uncheck();
    await page.locator(`#recs [data-candidate="${candidateId}"] input:not(:checked)`).waitFor();
    await page.screenshot({ path: '07-final-and-selection.png' });
  }, candidateId);
  assert.equal(session.candidates.get(candidateId).selected, false);

  await browser(async (page, text) => {
    await page.route('**/api/chat', route => route.fulfill({
      status: 503, contentType: 'application/json', body: '{"error":{"message":"Fixture send failure"}}',
    }), { times: 1 });
    await editor.fill(text);
    await editor.press('Enter');
    await phase('failed');
    const outgoing = page.locator('#messages .msg.user').filter({ hasText: text });
    const id = await outgoing.getAttribute('data-message');
    await page.screenshot({ path: '08-retry.png' });
    await outgoing.getByRole('button', { name: '再送する' }).click();
    await phase('queued');
    check(await outgoing.count() === 1 && await outgoing.getAttribute('data-message') === id, 'Retry did not reuse the original outgoing bubble');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const style = await page.locator('#chat-progress-label').evaluate(element => getComputedStyle(element, '::before').animationName);
    check(style === 'none', 'Queue status ignored reduced motion');
    check(await page.locator('#chat-progress-elapsed').isVisible(), 'Reduced motion hid elapsed time');
  }, secondQuestion);
  const second = await agent('next', ['--timeout', '1']);
  assert.equal(second.payload.text, secondQuestion);
  await publish('progress', { messageId: second.messageId, revision: 0, text: 'ビルドの手順を確認しています。' });
  await session.startScan();

  // Assert
  await browser(async page => {
    await page.getByText('この回答は以前のスキャンリビジョンについてのものです。', { exact: true }).first().waitFor();
    check(await replies.getByText('ビルドの手順を確認しています。', { exact: true }).isVisible(), 'A rescan erased previous progress');
    check(await replies.locator('.chat-finding input').count() === 0, 'A stale reply still exposes a selection control');
    check(await replies.filter({ hasText: /確認しています/ }).count() === 2, 'Expected two independent completed or stale reply bubbles');
  });
  assert.equal(session.chat.filter(message => message.text === secondQuestion).length, 1);
  console.log('PASS: already-held state reads deliver CLI progress and final, queue/delay, reconnect, same reply ID, selection, retry, reduced motion, rescan');
} finally {
  await cli('video-stop').catch(() => {});
  await cli('close').catch(() => {});
  bridge?.server.close();
  clearInterval(session?.timer);
  await fx.cleanup();
}
