// Run in the skill directory with: node tests/browser/chat-questions.mjs [output-dir]
// Pass --legacy as the final argument to verify the older session's wire shape.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startBridge } from '../../scripts/lib/bridge.mjs';
import { idFor, makeFixture, newSession } from '../helpers.mjs';

const out = path.resolve(process.argv[2] ?? await fsp.mkdtemp(path.join(os.tmpdir(), 'disk-map-questions-')));
const legacy = process.argv.includes('--legacy');
await fsp.mkdir(out, { recursive: true });
const fx = await makeFixture();
const cliName = 'chat-question-' + randomUUID().slice(0, 8);
const execute = promisify(execFile);
const positive = legacy ? 'Keep the generated files' : '生成物を保持する';
const negative = legacy ? 'Mark the generated files for review' : '生成物を削除候補にする';
const expected = legacy ? {
  ready: 'Ready for a message', sent: 'Accepted by disk map · waiting for a reply', reply: 'Waiting for your reply',
  off: 'Codex connection unconfirmed', paused: 'Session paused',
  queued: 'Queued in disk map · waiting to reach Codex', timeout: 'Disk map did not respond in time',
  local: 'Connected to disk map', expired: 'Viewer access expired',
  prompt: 'Type your reply…', ended: 'Session ended', error: 'Message could not be sent',
} : {
  ready: 'メッセージを送れます', sent: 'ディスクマップで受け付け済み・Codex への配信待ち', reply: 'あなたの返信待ち',
  off: 'Codex に接続できません', paused: 'セッション一時停止中',
  queued: 'ディスクマップで受け付け済み・Codex への配信待ち', timeout: 'ディスクマップの応答がタイムアウトしました',
  local: 'ディスクマップに接続中', expired: 'ビューワーの認証期限切れ',
  prompt: '返信を入力…', ended: 'セッション終了', error: 'メッセージを送信できませんでした',
};
const cli = async (...args) => {
  try {
    const { stdout } = await execute('playwright-cli', ['-s=' + cliName, ...args], { cwd: out, timeout: 45_000 });
    if (stdout.includes('### Error')) throw new Error(stdout.split('### Error').at(-1).trim());
  } catch (error) {
    const detail = (error.stdout || error.stderr || error.message).split('### Error').at(-1);
    throw new Error(detail.replace(/#t=[^\s"']+/g, '#t=[redacted]').trim());
  }
};
const browser = (action, detail) => cli('run-code', `async page => {
  page.setDefaultTimeout(8000);
  const expected = ${JSON.stringify(expected)};
  const choice = page.getByRole('button', { name: ${JSON.stringify(positive)}, exact: true });
  const editor = page.locator('#chat-input');
  const progress = label => page.getByText(label, { exact: true }).and(page.locator('#chat-progress-label')).waitFor();
  const status = label => page.getByText(label, { exact: true }).and(page.locator('#agent-label')).waitFor();
  const check = (value, message) => { if (!value) throw new Error(message); };
  const checkQuestionInView = async () => {
    const thread = await page.locator('.chat-thread').boundingBox();
    const question = await page.locator('#messages .agent').last().boundingBox();
    const options = await choice.boundingBox();
    check(question && thread && options && question.y >= thread.y - 1
      && question.y + question.height <= thread.y + thread.height + 1
      && question.y + question.height < options.y, 'The latest question is clipped above its reply choices');
  };
  await (${action})(page, ${JSON.stringify(detail)});
}`);

let session;
let bridge;
let wakes = 0;
try {
  // Arrange
  session = await newSession(fx, { locale: legacy ? 'en' : 'ja' });
  if (legacy) {
    const serverState = session.getState.bind(session);
    session.getState = after => {
      const state = serverState(after);
      delete state.outstandingQuestionId;
      delete state.agent.connection;
      for (const item of state.chat ?? []) delete item.delivery;
      return state;
    };
  }
  await session.startScan();
  bridge = await startBridge(session, { assetsDir: fileURLToPath(new URL('../../assets/', import.meta.url)) });
  const agent = async (route, body) => {
    const response = await fetch(bridge.origin + '/agent/' + route, {
      headers: { Authorization: 'Bearer ' + bridge.agentToken, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  const scan = await agent('next?timeout=2');
  await session.mailbox.answer(scan.messageId);
  if (!legacy) session.attachBrowserRelay({
    check: async () => true,
    wake: async () => { wakes += 1; },
    close: () => {},
  });
  for (let i = 1; i <= 10; i++) {
    const messageId = randomUUID();
    await agent('host-chat', { scanId: session.scanId, revision: 0, messageId, text: `Earlier topic ${i} from the host chat.` });
    await agent('responses', {
      messageId, revision: 0,
      text: 'This earlier discussion checked fixture worktrees and explained which paths should be kept. ' + 'It adds realistic space to the chat history. '.repeat(3),
    });
  }

  await cli('open', '--browser=chromium');
  await cli('resize', '1280', '900');
  await cli('video-start', 'chat-questions.webm', '--size=1280x900', '--cursor');
  await browser(async (page, { url, legacy }) => {
    if (legacy) await page.route('**/api/state?*', async route => {
      const response = await route.fetch();
      const state = await response.json();
      delete state.stateWait;
      await route.fulfill({ response, json: state });
    });
    await page.goto(url);
    await progress(expected.ready);
    if (legacy) await page.route('**/api/reconnect', route => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
    if (!legacy) {
      await status('Codex を呼び出せます');
      check(await page.locator('#agent').getAttribute('data-signal') === 'medium', 'An available route looks like a live consumer');
    }
    await page.locator('#agent').press('Enter');
    await page.locator('#agent-panel:popover-open').waitFor();
    const badge = await page.locator('#agent').boundingBox();
    const popup = await page.locator('#agent-panel').boundingBox();
    check(popup.y >= badge.y + badge.height - 1 && popup.y <= badge.y + badge.height + 12, 'Connection details are not anchored below their header control');
    check((await page.locator('#conn-browser').innerText()) === expected.local, 'The popover did not show the local link separately');
    check((await page.locator('#conn-browser-time').innerText()).match(/\d+:\d+:\d+/), 'Last local contact time is absent');
    if (!legacy) {
      check((await page.locator('#conn-codex-time').innerText()) === '応答未確認', 'A passive host request was reported as confirmed Codex contact');
    }
    await page.keyboard.press('Escape');
    await page.locator('#agent-panel').waitFor({ state: 'hidden' });
    check(await page.locator('#agent').evaluate(button => document.activeElement === button), 'Escape did not restore status control focus');
    if (!legacy) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('#agent').click();
      const panel = page.locator('#agent-panel:popover-open');
      await panel.waitFor();
      const box = await panel.boundingBox();
      check(box.x >= 0 && box.width + box.x <= 391, 'The connection popover overflows mobile');
      await page.screenshot({ path: 'connection-mobile.png' });
      await page.keyboard.press('Escape');
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    await editor.fill('Can we review the generated files?');
    await editor.press('Enter');
    await progress(expected.sent);
  }, { url: bridge.viewerUrl, legacy });

  const incoming = await agent('next?timeout=2');
  assert.equal(incoming.payload.text, 'Can we review the generated files?');
  if (!legacy) await browser(async page => {
    await status('Codex がメッセージを処理中');
    await progress('Codex に届きました・回答待ち');
    check(await page.locator('#agent').getAttribute('data-signal') === 'full', 'A claimed message did not show a genuine consumer');
  });
  const reply = legacy ? {
    text: '[Reply requested]What should we do with the generated files?\n\nOptions\n- ' + positive + '\n- ' + negative,
  } : { text: '生成物をどうしますか？', expectsReply: true, replyOptions: [positive, negative] };
  // An attached folder normally offers starter prompts and must leave room for the actual choices.
  session.chatContext = session.chatReferences([idFor(session, path.join(fx.home, 'Movies', 'old-demo'))]);
  const question = await agent('responses', { messageId: incoming.messageId, revision: 0, ...reply });
  await browser(async page => {
    await progress(expected.reply);
    await choice.waitFor();
    check(await page.locator('#starters').isHidden(), 'Starter prompts crowd the outstanding question and its choices');
    // Measure a complete cycle while the browser visibly waits for the person to choose.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const waiting = page.locator('#chat-progress');
    const pulse = await waiting.evaluate(async panel => {
      const label = panel.querySelector('#chat-progress-label');
      const samples = [];
      for (let i = 0; i < 18; i++) {
        samples.push(Number(getComputedStyle(label, '::before').opacity));
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      return { period: getComputedStyle(panel).animationDuration, contrast: Math.max(...samples) - Math.min(...samples), textOpacity: getComputedStyle(label).opacity };
    });
    check(pulse.period === '3.2s' && pulse.contrast > 0.4 && pulse.textOpacity === '1', 'Waiting for the user must pulse slowly with the label continuously readable');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    check(await waiting.evaluate(panel => getComputedStyle(panel).animationName === 'none' &&
      getComputedStyle(panel.querySelector('#chat-progress-label'), '::before').animationName === 'none'), 'The reply prompt must stay still in reduced motion');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    check(await choice.isEnabled(), 'The live reply choice is disabled');
    check(await editor.getAttribute('placeholder') === expected.prompt, 'The composer did not switch to a reply prompt');
    check(await page.locator('#chat-options button').count() === 2, 'The displayed question did not produce exactly two choices');
    check(!((await page.locator('#messages .agent').last().innerText()).includes('[Reply requested]')), 'The legacy marker leaked into the agent bubble');
    check(await page.locator('#messages .agent').last().evaluate(message => {
      const range = document.createRange();
      range.selectNode([...message.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()));
      return message.querySelector('.who').getBoundingClientRect().bottom <= range.getBoundingClientRect().top + 1;
    }), 'The agent’s name should be on its own line above the message');
    await checkQuestionInView();
    await page.reload();
    await progress(expected.reply);
    await choice.waitFor();
    await checkQuestionInView();
    await page.screenshot({ path: 'question-loaded-with-history.png' });
    await page.locator('.chat-thread').evaluate(thread => { thread.scrollTop = 50; });
    await editor.fill('My private draft');
    const jump = page.locator('#show-question');
    await jump.waitFor({ state: 'visible' });
    await jump.click();
    await checkQuestionInView();
    check(await editor.inputValue() === 'My private draft', 'Returning to the question erased the draft');
    await jump.waitFor({ state: 'hidden' });
    await page.locator('.chat-thread').evaluate(thread => { thread.scrollTop = 50; });
  });

  session.agent.leaseUntil = 0;
  session.tick();
  if (!legacy) session.browserConnection.setRelay('failed', true);
  await browser(async page => {
    await status(expected.off);
    await progress(expected.reply);
    check(await choice.isEnabled(), 'The reachable viewer cannot queue a reply while the agent is disconnected');
    check(await editor.inputValue() === 'My private draft', 'The disconnected state erased the draft');
    check(await page.locator('.chat-thread').evaluate(thread => thread.scrollTop) === 50, 'A status change moved the reader away from the history');
    await page.locator('.chat-thread').evaluate(thread => { thread.scrollTop = thread.scrollHeight; });
  });

  await browser(async page => {
    await page.route('**/api/state?after=*', async route => {
      await new Promise(resolve => setTimeout(resolve, 5250));
      await route.abort().catch(() => {});
    });
    await editor.focus();
    await status(expected.timeout);
    check(await choice.isDisabled(), 'A timed-out local service left the choices enabled');
    check(await page.locator('#agent').getAttribute('data-signal') === 'offline', 'A timed-out local probe left a live signal');
    check(await editor.evaluate(input => document.activeElement === input), 'Transport failure stole composer focus');
    check(await editor.inputValue() === 'My private draft', 'Transport failure erased the editor draft');
    await page.unroute('**/api/state?after=*');
    await page.locator('#agent').click();
    await page.locator('#conn-retry').click();
    await progress(expected.reply);
    await page.locator('#conn-retry[aria-disabled="false"]').waitFor();
    await page.keyboard.press('Escape');
  });

  session.paused = true;
  session.bump();
  const beforeResume = session.chat.length;
  await browser(async page => {
    await progress(expected.paused);
    check(await choice.isDisabled(), 'Paused session left an active reply choice');
    const resume = page.locator('#chat-resume');
    check(await resume.isVisible(), 'The paused composer has no Resume control');
    await page.screenshot({ path: 'question-paused.png' });
    await resume.click();
    await progress(expected.reply);
  });
  assert.equal(session.paused, false);
  assert.equal(session.chat.length, beforeResume);
  if (!legacy) {
    assert.ok(wakes >= 1);
    await browser(async page => {
      await status('Codex を呼び出し中');
      await page.locator('#agent').click();
      await page.locator('#agent-panel:popover-open').waitFor();
      await page.screenshot({ path: 'connection-waking.png' });
      await page.keyboard.press('Escape');
    });
    session.browserConnection.setRelay('unconfirmed', true);
    await browser(async page => {
      await status('Codex の受信を未確認');
      check(await page.locator('#agent').getAttribute('data-signal') === 'low', 'Unconfirmed receipt looked like a connection or a failure');
      check(await page.locator('#chat-resume').isVisible(), 'Unconfirmed receipt had no browser retry control');
    });

    await browser(async page => {
      let release;
      let started;
      const waiting = new Promise(resolve => { release = resolve; });
      const began = new Promise(resolve => { started = resolve; });
      let oldPoll = true;
      await page.route('**/api/state?after=*', async route => {
        if (!oldPoll) return route.continue();
        oldPoll = false;
        started();
        await waiting;
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
      });
      await began;
      await page.locator('#agent').click();
      const immediateRefresh = page.waitForRequest(request => {
        const url = new URL(request.url());
        return url.pathname === '/api/state' && !url.searchParams.has('waitMs');
      });
      await page.locator('#conn-retry').click();
      await immediateRefresh;
      await page.locator('#conn-retry[aria-disabled="false"]').waitFor();
      const oldResponse = page.waitForResponse(response => response.url().includes('/api/state?') && response.status() === 503);
      release();
      await oldResponse;
      await page.unroute('**/api/state?after=*');
      check((await page.locator('#conn-browser').innerText()) === expected.local, 'An earlier failed poll overrode a newer successful retry');
      await page.keyboard.press('Escape');
    });
  }

  // Act
  await browser(async page => {
    await progress(expected.reply);
    await page.route('**/api/chat*', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"message":"Fixture transport failure"}}' });
    }, { times: 1 });
    await choice.click();
    await progress(expected.error);
    check(await editor.inputValue() === 'My private draft', 'A failed submission erased the draft');
    await choice.evaluate(button => { button.click(); button.click(); });
    await progress(expected.queued);
    await page.locator('#chat-options').waitFor({ state: 'hidden' });
    check(await editor.inputValue() === 'My private draft', 'Choosing a reply erased the editor’s unrelated draft');
    await page.screenshot({ path: 'question-queued.png' });
  });
  const answer = await agent('next?timeout=2');
  assert.equal(answer.payload.text, positive);
  if (!legacy) assert.equal(answer.payload.replyTo, question.id);
  assert.equal(session.chat.filter(entry => entry.role === 'user' && entry.text === positive).length, 1);

  session.paused = true;
  session.bump();
  await browser(async page => {
    await progress(expected.paused);
    check(await editor.isDisabled(), 'A paused session allowed the pending reply to be submitted again');
    await page.locator('#chat-resume').click();
  });
  // Simulate the host being busy for longer than the viewer's idle window.
  session.lastViewerActivity = Date.now() - 181_000;
  await agent('responses', { messageId: answer.messageId, revision: 0, text: 'I have recorded your choice.', ...(legacy ? {} : { expectsReply: false }) });
  session.tick();

  // Assert
  await browser(async (page, legacy) => {
    await progress(expected.ready);
    await page.locator('#messages .agent').filter({ hasText: 'I have recorded your choice.' }).waitFor();
    if (legacy) {
      const requestedWait = await page.evaluate(() => performance.getEntriesByType('resource')
        .some(({ name }) => new URL(name).searchParams.has('waitMs')));
      check(!requestedWait, 'A client used long polling on a server without the stateWait capability');
    }
    check(await editor.isEnabled(), 'A delayed answer left the composer paused');
    if (!legacy) {
      await page.locator('#export').click();
      await page.locator('#report-download').waitFor();
      const exportDownload = page.waitForEvent('download');
      await page.locator('#report-download').click();
      await (await exportDownload).saveAs('exported-report.html');
    }
    await page.locator('#end').click();
    await progress(expected.ended);
    if (!legacy) {
      await page.route('**/api/**', route => route.abort());
      const finalDownload = page.waitForEvent('download');
      await page.locator('#report-download').click();
      const report = await finalDownload;
      check(report.url().startsWith('blob:'), 'The final report still requires the local server');
      await report.saveAs('ended-report.html');
      await page.unroute('**/api/**');
    }
    await page.route('**/api/state?after=*', route => route.fulfill({ status: 401, contentType: 'application/json', body: '{}' }));
    await page.reload();
    await status(expected.expired);
    check((await page.locator('#map .empty').innerText()) === expected.expired, 'The map looked like a scan started after authorization expired');
    for (const id of ['cleanup', 'chat-send', 'end']) {
      check(await page.locator('#' + id).isDisabled(), 'Expired access left a live action enabled');
    }
    await page.locator('#agent').click();
    check(await page.locator('#conn-retry').isDisabled(), 'Expired access still offers an authenticated retry');
  }, legacy);
  if (!legacy) {
    const paths = ['exported-report.html', 'ended-report.html'];
    for (const file of paths) {
      const html = await fsp.readFile(path.join(out, file), 'utf8');
      assert.match(html, /<!doctype html>/i);
      assert.doesNotMatch(html, /<script/i);
    }
  }
  console.log((legacy ? 'Legacy English' : 'Structured Japanese') + ' chat choices, recovery, pending, errors and single submission passed.');
} finally {
  await cli('video-stop').catch(() => {});
  await cli('close').catch(() => {});
  bridge?.server.close();
  clearInterval(session?.timer);
  await session?.pauseReport;
  await fx.cleanup();
}
