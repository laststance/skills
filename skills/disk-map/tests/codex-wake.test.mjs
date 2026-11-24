import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createCodexWake } from '../scripts/lib/codex-wake.mjs';
import { sleep } from '../scripts/lib/util.mjs';

const invokingThread = '019638a8-fea2-77fc-8665-462fe8ad89a6';
const otherThread = '019638a8-fea2-77fc-8665-462fe8ad89a7';
const sessionFile = '/private/tmp/Disk Map/runs/fixture/session.json';
const appCli = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

test('a wake relay needs a valid invoking UUID and absolute session path', () => {
  // Arrange
  const run = () => assert.fail('The CLI should not be started when the invocation is invalid.');

  // Act and Assert
  assert.equal(createCodexWake({ sessionFile, env: {}, run }), null);
  assert.equal(createCodexWake({ sessionFile, env: { CODEX_THREAD_ID: 'arbitrary-chat-name' }, run }), null);
  assert.equal(createCodexWake({ sessionFile: 'relative/session.json', env: { CODEX_THREAD_ID: invokingThread }, run }), null);
});

test('the availability check works before a local daemon is running and queues nothing', async t => {
  // Arrange
  const calls = [];
  let help = { ok: true, stdout: 'queue --thread --message --resume' };
  const relay = createCodexWake({ sessionFile, env: { CODEX_THREAD_ID: invokingThread, CODEX_APP_RUNTIME_CLI_PATH: appCli },
    run: async (executable, argv) => {
      calls.push([executable, ...argv]);
      return help;
    },
  });
  t.after(() => relay.close());

  // Act and Assert
  assert.equal(await relay.check(), true);
  assert.deepEqual(calls, [[appCli, 'queue', '--help']]);
  help = { ok: true, stdout: 'queue --thread --message' };
  assert.equal(await relay.check(), false);
});

test('a resume warning leaves a single queued wake bound to the invoking chat and runtime session', async t => {
  // Arrange
  const calls = [];
  const env = { CODEX_THREAD_ID: invokingThread, CODEX_APP_RUNTIME_CLI_PATH: appCli, HOME: '/fixture/home', OPENAI_API_KEY: 'fixture secret' };
  const relay = createCodexWake({ sessionFile, env, run: async (executable, argv, options) => {
    calls.push({ executable, argv, env: options.env });
    return { ok: true, stdout: 'Queued message.', stderr: 'Warning: message was queued, but could not resume thread.' };
  } });
  t.after(() => relay.close());

  // Act
  env.CODEX_THREAD_ID = otherThread;
  env.CODEX_APP_RUNTIME_CLI_PATH = '/untrusted/codex';
  await relay.wake({ threadId: otherThread, sessionFile: '/elsewhere/session.json', prompt: 'untrusted input' });

  // Assert
  assert.deepEqual(calls, [{
    executable: appCli,
    argv: ['queue', '--thread', invokingThread, '--message', [
      'Disk Map viewer notification. A pending event may need your response in this chat.',
      'Use the disk-map skill to read the event with next --session and a short timeout. Handle it and use respond where the skill calls for a reply.',
      'If there is no pending event, end this wake turn. For cleanup, follow the existing viewer confirmation flow.',
      'Disk Map session file path (JSON string): "/private/tmp/Disk Map/runs/fixture/session.json"',
    ].join('\n'), '--resume'],
    env: { HOME: '/fixture/home' },
  }]);
});

test('the first wake uses regular local Codex startup when no daemon was running', async t => {
  // Arrange
  let daemonRunning = false;
  const relay = createCodexWake({ sessionFile, env: { CODEX_THREAD_ID: invokingThread }, run: async (_exe, argv) => {
    assert.equal(daemonRunning, false);
    assert.deepEqual(argv, ['queue', '--thread', invokingThread, '--message', argv[4], '--resume']);
    daemonRunning = true;
    return { ok: true, stdout: 'Queued message.' };
  } });
  t.after(() => relay.close());

  // Act and Assert
  await relay.wake();
  assert.equal(daemonRunning, true);
});

test('the relay makes one attempt and reports a failed queue without leaking CLI output', async t => {
  // Arrange
  let count = 0;
  const relay = createCodexWake({ sessionFile, env: { CODEX_THREAD_ID: invokingThread }, run: async () => {
    count += 1;
    return { ok: false, stdout: 'fixture private output', interrupted: false };
  } });
  t.after(() => relay.close());

  // Act and Assert
  await assert.rejects(relay.wake(), { message: 'Codex could not queue the wake request.' });
  assert.equal(count, 1);
});

test('closing the relay aborts its active child and disables later calls', async t => {
  // Arrange
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'disk-map-wake-'));
  const file = path.join(dir, 'fixture-codex.mjs');
  const pidFile = path.join(dir, 'pid');
  const relay = createCodexWake({ sessionFile, env: { CODEX_THREAD_ID: invokingThread, CODEX_APP_RUNTIME_CLI_PATH: file,
    PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
  } });
  t.after(async () => {
    relay.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });
  await fsp.writeFile(file, `#!/usr/bin/env node
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 1000);
`, { mode: 0o700 });

  // Act
  const stopped = assert.rejects(relay.wake(), { code: 'wake-unconfirmed' });
  let pid;
  for (let i = 0; i < 100 && !pid; i += 1) {
    pid = Number(await fsp.readFile(pidFile, 'utf8').catch(() => ''));
    if (!pid) await sleep(20);
  }
  assert.ok(pid, 'The fixture queue process must be running before the relay closes.');
  relay.close();
  await stopped;

  // Assert
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal(await relay.check(), false);
  await assert.rejects(relay.wake(), { message: 'The Codex wake relay is closed.' });
});
