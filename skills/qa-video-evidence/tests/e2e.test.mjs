import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const SKILL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(SKILL, 'scripts', 'qa-video-evidence.mjs');
const APP = path.join(SKILL, 'fixtures', 'demo-app');
const PLAN = path.join(SKILL, 'fixtures', 'demo-plan.json');
const LOCK = path.join(os.tmpdir(), 'qa-video-evidence-tests.lock');

/**
 * Hold one lock folder in the OS temp dir while this file uses the
 * playwright-cli session names, which are global. render.test.mjs and
 * e2e.test.mjs both take it, so node --test can run them in parallel.
 */
async function holdSessionLock() {
  for (;;) {
    try {
      fs.mkdirSync(LOCK);
      fs.writeFileSync(path.join(LOCK, 'pid'), String(process.pid));
      return () => fs.rmSync(LOCK, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // A lock whose owner died is stale; a missing pid file means it is being written.
      const pid = lockOwner();
      if (pid > 0 && !isAlive(pid)) fs.rmSync(LOCK, { recursive: true, force: true });
      await sleep(250);
    }
  }
}

/** The pid in the lock folder, or 0 while it is not written yet. */
function lockOwner() {
  try {
    return Number(fs.readFileSync(path.join(LOCK, 'pid'), 'utf8')) || 0;
  } catch {
    return 0;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Run the CLI from the fixture app's folder, as an agent in that project would. */
function qve(args, env = process.env) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: APP, encoding: 'utf8', env });
}

/** Run the CLI and fail the test with its stderr unless it exits 0. */
function ok(...args) {
  const result = qve(args);
  assert.equal(result.status, 0, `${args[0]} exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}

/** Evaluate an expression in the recorded page through `pw` and return its value. */
function evalInPage(run, expression) {
  return JSON.parse(ok('pw', '--run', run, '--', '--raw', 'eval', expression).trim());
}

/** Session names `playwright-cli list` reports. */
function openSessions() {
  const list = spawnSync('playwright-cli', ['list'], { cwd: os.tmpdir(), encoding: 'utf8' });
  return [...list.stdout.matchAll(/^- ([\w-]+):$/gm)].map((m) => m[1]);
}

/** The RGB of one pixel of a video at a time, as [r, g, b]. */
function rgbAt(video, sec, x, y) {
  // Convert first: a 1x1 crop of yuv420p has no chroma plane.
  const out = spawnSync('ffmpeg', ['-v', 'error', '-ss', sec.toFixed(3), '-i', video, '-frames:v', '1', '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return [...out.stdout];
}

function isColor(rgb, hex) {
  const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return rgb.length === 3 && rgb.every((v, k) => Math.abs(v - want[k]) <= 24);
}

/** Assert a pixel is within ±24 per channel of a hex color. */
function assertColor(rgb, hex, what) {
  assert.ok(isColor(rgb, hex), `${what}: expected ${hex} ±24, got rgb(${rgb.join(', ')})`);
}

/** Index of the first frame whose pixel (x, y) matches `hex`, or -1. */
function firstFrameWithColor(video, x, y, hex) {
  const out = spawnSync('ffmpeg', ['-v', 'error', '-i', video, '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 });
  for (let k = 0; k * 3 + 2 < out.stdout.length; k += 1) {
    if (isColor([...out.stdout.subarray(k * 3, k * 3 + 3)], hex)) return k;
  }
  return -1;
}

function ffprobe(file) {
  return JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }).stdout);
}

// Hooks are scoped to this suite so it also runs safely in one process with the other files (tests/index.js).
describe('demo app, end to end', () => {
  let release;
  let server;
  let url;
  let out;
  let run;

  before(async () => {
    release = await holdSessionLock();
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-video-evidence-e2e-'));
    server = spawn(process.execPath, ['server.mjs'], { cwd: APP, env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
    url = await new Promise((resolve, reject) => {
      let buffer = '';
      server.stdout.setEncoding('utf8');
      server.stdout.on('data', (chunk) => {
        buffer += chunk;
        if (buffer.includes('\n')) resolve(buffer.split('\n')[0].trim());
      });
      server.once('exit', (code) => reject(new Error(`demo server exited ${code}`)));
    });
  });

  after(() => {
    for (const session of ['qa-video-evidence', 'qa-video-evidence-hud']) spawnSync('playwright-cli', [`-s=${session}`, 'close'], { cwd: os.tmpdir() });
    server?.kill();
    // QA_VIDEO_EVIDENCE_KEEP=1 keeps the run folder for a look at contact-sheet.jpg.
    if (out && !process.env.QA_VIDEO_EVIDENCE_KEEP) fs.rmSync(out, { recursive: true, force: true });
    release?.();
  });

  // protects=doctor passes on a machine that has every tool; fails_when=doctor exits non-zero or prints a missing item with Node 24, playwright-cli 0.1.22 and ffmpeg with libx264 installed; no_claim=only this machine's tool set
  test('doctor exits 0 when node, playwright-cli, ffmpeg with libx264, ffprobe and page.screencast are present', () => {
    // Arrange
    const args = ['doctor'];

    // Act
    const result = qve(args);

    // Assert
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^ok: /);
  });

  // protects=doctor names a missing ffmpeg instead of letting render fail later; fails_when=doctor exits 0 or does not name ffmpeg when ffmpeg is off PATH; no_claim=ffmpeg is hidden by dropping its folder from PATH, not uninstalled
  test('doctor exits 1 and names ffmpeg when ffmpeg is not on PATH', () => {
    // Arrange
    const PATH = process.env.PATH.split(path.delimiter)
      .filter((dir) => !fs.existsSync(path.join(dir, 'ffmpeg')))
      .join(path.delimiter);

    // Act
    const result = qve(['doctor'], { ...process.env, PATH });

    // Assert
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^ffmpeg: not on PATH$/m);
  });

  // protects=a bad plan stops open before any browser starts, one line per violation; fails_when=open exits other than 2, prints other than 2 lines, or leaves a qa-video-evidence session; no_claim=none beyond protects
  test('open with a 0-step plan and a spaced name exits 2, prints 2 violation lines and starts no session', () => {
    // Arrange
    const plan = path.join(out, 'bad-plan.json');
    const valid = JSON.parse(fs.readFileSync(PLAN, 'utf8'));
    fs.writeFileSync(plan, JSON.stringify({ ...valid, name: 'demo app', steps: [] }));

    // Act
    const result = qve(['open', '--plan', plan, '--url', url, '--out', out]);

    // Assert
    assert.equal(result.status, 2);
    assert.deepEqual(result.stderr.trim().split('\n'), ['name: must match ^[a-z0-9][a-z0-9-]{0,63}$ (got "demo app")', 'steps: must have 1-8 steps (got 0)']);
    assert.ok(!openSessions().includes('qa-video-evidence'), 'no session started');
    assert.deepEqual(fs.readdirSync(out), ['bad-plan.json']);
  });

  // protects=a real QA run of the demo app becomes one verified mp4 whose HUD, timing and summary match what happened; fails_when=any of format, length, fast-forward, step results, API count and masking, console count, app pixels, HUD colors, request-to-frame sync, session cleanup or hud/ cleanup is wrong; no_claim=one local fixture app in headless Chromium on this Mac; the 9 s idle is a sleep in the test, standing in for an agent writing notes
  test('a 3-step run of the demo app records, renders and verifies a ja evidence video', async (t) => {
    // Arrange
    run = ok('open', '--plan', PLAN, '--url', url, '--out', out).trim();
    t.diagnostic(`run folder: ${run}`);

    // Act
    ok('record', '--run', run);
    ok('step', '--run', run, '1');
    ok('doing', '--run', run, 'Loading the data');
    ok('check', '--run', run, '1', 'start');
    ok('act', '--run', run, '--text', 'Click Load', '--mark', 'Load', '--', 'click', '#load');
    ok('check', '--run', run, '1', evalInPage(run, "document.querySelector('#out').textContent") === '{"ok":true}' ? 'pass' : 'fail');
    ok('result', '--run', run, '1', 'ok');
    await sleep(9000);
    ok('step', '--run', run, '2');
    ok('doing', '--run', run, 'Breaking the page');
    ok('check', '--run', run, '1', 'start');
    ok('act', '--run', run, '--text', 'Click Break', '--mark', 'Break', '--', 'click', '#break');
    const banner = evalInPage(run, "document.querySelector('.error-banner') !== null");
    ok('check', '--run', run, '1', banner ? 'pass' : 'fail', '--note', 'No error banner');
    ok('result', '--run', run, '2', 'ng', '--note', 'No error banner after the error');
    ok('step', '--run', run, '3');
    ok('doing', '--run', run, 'Greeting Ada');
    ok('check', '--run', run, '1', 'start');
    ok('act', '--run', run, '--text', 'Type Ada', '--mark', 'Name', '--', 'fill', '#name', 'Ada');
    ok('act', '--run', run, '--text', 'Press Enter', '--', 'press', 'Enter');
    ok('check', '--run', run, '1', evalInPage(run, "document.querySelector('#greeting').textContent") === 'Hello, Ada' ? 'pass' : 'fail');
    ok('result', '--run', run, '3', 'ok');
    ok('stop', '--run', run);
    const sessionsAfterStop = openSessions();
    const mp4 = ok('render', '--run', run).trim();
    const sessionsAfterRender = openSessions();
    const verified = qve(['verify', '--run', run]);

    // Assert
    const probe = ffprobe(mp4);
    const summary = JSON.parse(fs.readFileSync(path.join(run, 'summary.json'), 'utf8'));
    const states = JSON.parse(fs.readFileSync(path.join(run, 'hud-states.json'), 'utf8'));
    const duration = Number(probe.format.duration);
    // One h264 1920x1080 30 fps mp4 with no audio.
    assert.deepEqual(fs.readdirSync(out).filter((f) => f.endsWith('.mp4')), [path.basename(mp4)]);
    assert.deepEqual(
      probe.streams.map((s) => [s.codec_type, s.codec_name, s.width, s.height, s.r_frame_rate]),
      [['video', 'h264', 1920, 1080, '30/1']],
    );
    // Length matches summary.json, and fast-forward saves at least 5 s over cards plus real time.
    assert.ok(Math.abs(duration - summary.durationSec) <= 0.1, `mp4 ${duration} s vs summary ${summary.durationSec} s`);
    assert.ok(duration <= summary.recordedSec + 13.0 - 5, `mp4 ${duration} s is not 5 s shorter than ${summary.recordedSec} + 13.0 s`);
    // Step results, API counts, console count, and the 9 s idle squeezed under 2 s.
    assert.deepEqual(summary.steps.map((s) => s.result), ['ok', 'ng', 'ok']);
    assert.deepEqual(summary.steps.map((s) => s.apiCount), [1, 0, 0]);
    assert.equal(summary.consoleCount, 1);
    assert.ok(summary.fastForward.some((f) => f.realSec >= 9.0 && f.playedSec <= 2.0), JSON.stringify(summary.fastForward));
    // raw.webm is the 1280x800 app with its red footer at the bottom.
    const raw = ffprobe(path.join(run, 'raw.webm')).streams[0];
    assert.deepEqual([raw.width, raw.height], [1280, 800]);
    assertColor(rgbAt(path.join(run, 'raw.webm'), 0.5, 640, 790), '#dc2626', 'raw.webm footer at (640, 790)');
    // #status turns green in the mp4 within 0.2 s of the request's finish time.
    const greenFrame = firstFrameWithColor(mp4, 1200, 320, '#16a34a');
    assert.ok(greenFrame >= 0, '#status never turns green in the mp4');
    assert.ok(Math.abs(greenFrame / 30 - summary.requests[0].finishedAtSec) <= 0.2, `green at ${greenFrame / 30} s, request finished at ${summary.requests[0].finishedAtSec} s`);
    // A step frame has the top band and side panel colors.
    const stepFrameSec = summary.steps[0].startSec + 0.5;
    assertColor(rgbAt(mp4, stepFrameSec, 10, 10), '#111827', 'top band at (10, 10)');
    assertColor(rgbAt(mp4, stepFrameSec, 1900, 1070), '#0b1220', 'side panel at (1900, 1070)');
    // hud-states.json: the failed check, the masked API row, the summary results.
    assert.ok(states.some((s) => s.step?.n === 2 && s.checks[0].status === 'fail'), 'step 2 shows its check failed');
    assert.ok(states.some((s) => s.step?.n === 1 && s.api.rows[0]?.params.join(' ') === 'token=*** id=5'), 'step 1 shows token=*** and id=5');
    assert.deepEqual(states.at(-1).summary.map((r) => r.result), ['問題なし', '問題あり', '問題なし']);
    // The token never reaches disk.
    for (const file of ['timeline.jsonl', 'summary.json', 'hud-states.json']) {
      assert.ok(!fs.readFileSync(path.join(run, file), 'utf8').includes('abc123'), `${file} holds the unmasked token`);
    }
    // Sessions closed, hud/ removed, nothing written into the project folder.
    assert.ok(!sessionsAfterStop.includes('qa-video-evidence'), `after stop: ${sessionsAfterStop}`);
    assert.deepEqual(sessionsAfterRender, []);
    assert.equal(fs.existsSync(path.join(run, 'hud')), false);
    assert.equal(fs.existsSync(path.join(APP, '.playwright-cli')), false);
    // verify accepts the mp4 and leaves the contact sheet.
    assert.equal(verified.status, 0, verified.stdout + verified.stderr);
    assert.ok(fs.existsSync(path.join(run, 'contact-sheet.jpg')));
  });

  // protects=render --lang en relabels the same run in English; fails_when=any of Checks, Now doing, Operations is missing or any of 確認事項, 今していること, 操作 remains; no_claim=checks hud-states.json labels; the stills are drawn from the same states
  test('re-rendering the same run with --lang en writes English labels and none of the Japanese ones', () => {
    // Arrange
    assert.ok(run, 'the ja run above produced a run folder');

    // Act
    ok('render', '--run', run, '--lang', 'en');
    const json = fs.readFileSync(path.join(run, 'hud-states.json'), 'utf8');

    // Assert
    for (const label of ['Checks', 'Now doing', 'Operations']) assert.ok(json.includes(`"${label}"`), `${label} is missing`);
    for (const label of ['確認事項', '今していること', '操作']) assert.ok(!json.includes(label), `${label} is still there`);
  });
});
