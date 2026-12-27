import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/qa-video-evidence.mjs');
const T0 = 1_800_000_000_000;

/** Open sessions of the runs whose folder has this name. Other runs on the machine are not ours to judge. */
function openSessions(folder) {
  const list = spawnSync('playwright-cli', ['list'], { cwd: os.tmpdir(), encoding: 'utf8' });
  return [...list.stdout.matchAll(/^- (.+):$/gm)].map((m) => m[1]).filter((name) => name.includes(`-${folder}-`));
}

/** The RGB of one pixel of a video at a time, as [r, g, b]. */
function rgbAt(video, sec, x, y) {
  // Convert first: a 1x1 crop of yuv420p has no chroma plane.
  const out = spawnSync('ffmpeg', ['-v', 'error', '-ss', sec.toFixed(3), '-i', video, '-frames:v', '1', '-vf', `format=rgb24,crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  return [...out.stdout];
}

/** Assert a pixel is within ±24 per channel of a hex color. */
function assertColor(actual, hex, what) {
  const want = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  assert.ok(actual.length === 3 && actual.every((v, k) => Math.abs(v - want[k]) <= 24), `${what}: expected ${hex} ±24, got rgb(${actual.join(', ')})`);
}

function ffprobe(file) {
  return JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }).stdout);
}

// Hooks are scoped to this suite so it also runs safely in one process with the other files (tests/index.js).
describe('render from a canned timeline (no app session)', () => {
  let out;
  let run;
  let rendered;

  before(() => {
    out = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-video-evidence-render-'));
    run = path.join(out, `canned-${process.pid}`);
    fs.mkdirSync(run);
    fs.writeFileSync(
      path.join(run, 'plan.json'),
      JSON.stringify({
        name: 'canned',
        lang: 'ja',
        title: 'Canned render',
        goal: 'Render works without /login?token=abc123',
        environment: ['ffmpeg testsrc'],
        steps: [{ title: 'Load data', checks: ['The JSON shows'] }],
      }),
    );
    // Recorded shape of one step: 0.5 s idle, a 2.2 s act with one fetch, 3.0 s of notes.
    const events = [
      { t: T0, type: 'video-start', epochMs: T0 },
      { t: T0 + 100, type: 'step', n: 1 },
      { t: T0 + 200, type: 'doing', text: 'Loading the data' },
      { t: T0 + 300, type: 'check', i: 1, state: 'start' },
      { t: T0 + 500, type: 'act-start', text: 'Click Load', mark: 'Load' },
      { t: T0 + 700, type: 'request', id: 1, method: 'GET', url: 'http://127.0.0.1:3000/data.json?token=abc123&id=5', resourceType: 'fetch' },
      { t: T0 + 1200, type: 'response', id: 1, status: 200, failed: false },
      // Writes that no API row shows: beacons, form posts and an upload, to this machine and to outside hosts.
      { t: T0 + 1300, type: 'request', id: 2, method: 'POST', url: 'http://127.0.0.1:3000/beacon', resourceType: 'ping' },
      { t: T0 + 1310, type: 'request', id: 3, method: 'POST', url: 'http://localhost:3000/form', resourceType: 'document' },
      { t: T0 + 1320, type: 'request', id: 4, method: 'DELETE', url: 'http://[::1]:3000/row/1', resourceType: 'other' },
      { t: T0 + 1330, type: 'request', id: 5, method: 'PUT', url: 'https://bucket.example.invalid/1', resourceType: 'other' },
      { t: T0 + 1340, type: 'request', id: 6, method: 'POST', url: 'https://example.invalid/collect', resourceType: 'ping' },
      { t: T0 + 1350, type: 'request', id: 7, method: 'PUT', url: 'https://bucket.example.invalid/2', resourceType: 'other' },
      { t: T0 + 1360, type: 'request', id: 8, method: 'POST', url: 'https://bucket.example.invalid/form', resourceType: 'document' },
      { t: T0 + 1370, type: 'request', id: 9, method: 'GET', url: 'https://cdn.example.invalid/a.js', resourceType: 'script' },
      { t: T0 + 1380, type: 'request', id: 10, method: 'PATCH', url: 'https://example.invalid/row/1', resourceType: 'other' },
      { t: T0 + 1390, type: 'request', id: 11, method: 'DELETE', url: 'https://example.invalid/row/1', resourceType: 'other' },
      { t: T0 + 2700, type: 'act-end', exitCode: 0 },
      { t: T0 + 3000, type: 'check', i: 1, state: 'pass' },
      { t: T0 + 3100, type: 'result', n: 1, result: 'ok', note: 'GET /x?token=abc123 gave 200' },
      { t: T0 + 5700, type: 'video-stop' },
    ];
    fs.writeFileSync(path.join(run, 'timeline.jsonl'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
    const raw = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1280x800:rate=30', '-t', '6', '-c:v', 'libvpx', '-b:v', '1M', path.join(run, 'raw.webm')], { encoding: 'utf8' });
    assert.equal(raw.status, 0, raw.stderr);
    // No first.png or last.png: render falls back to the first and last frame of raw.webm.
    rendered = spawnSync(process.execPath, [CLI, 'render', '--run', run], { cwd: os.tmpdir(), encoding: 'utf8' });
  });

  after(() => {
    for (const session of openSessions(path.basename(run))) spawnSync('playwright-cli', [`-s=${session}`, 'close'], { cwd: os.tmpdir() });
    if (out) fs.rmSync(out, { recursive: true, force: true });
  });

  // protects=render turns a timeline and raw.webm into an mp4 of the promised format; fails_when=render exits non-zero, or the mp4 is not h264 1920x1080 30 fps yuv420p with no audio; no_claim=raw.webm is ffmpeg testsrc and the timeline is canned, standing in for a recorded run; no app session runs
  test('render turns a canned timeline into one 1920x1080 30 fps h264 mp4 with no audio', () => {
    // Arrange
    const mp4 = `${run}.mp4`;

    // Act
    const probe = ffprobe(mp4);

    // Assert
    assert.equal(rendered.status, 0, rendered.stderr);
    assert.equal(rendered.stdout.trim(), mp4);
    const video = probe.streams.filter((s) => s.codec_type === 'video');
    assert.deepEqual(
      video.map((s) => [s.codec_name, s.width, s.height, s.r_frame_rate, s.pix_fmt]),
      [['h264', 1920, 1080, '30/1', 'yuv420p']],
    );
    assert.equal(probe.streams.filter((s) => s.codec_type === 'audio').length, 0);
  });

  // protects=the video is title 4 s + step list 4 s + retimed recording + summary 5 s, and summary.json says so; fails_when=a frame is gained or lost anywhere, or the 3.0 s of notes is not fast-forwarded to 0.8 s; no_claim=raw.webm is ffmpeg testsrc and the timeline is canned
  test('the rendered mp4 lasts 16.5 s: 8 s of cards, 3.5 s of retimed recording and a 5 s summary', () => {
    // Arrange
    const mp4 = `${run}.mp4`;

    // Act
    const probe = ffprobe(mp4);
    const summary = JSON.parse(fs.readFileSync(path.join(run, 'summary.json'), 'utf8'));

    // Assert
    assert.equal(probe.streams[0].nb_read_frames, '495');
    assert.equal(Number(probe.format.duration), 16.5);
    assert.equal(summary.durationSec, 16.5);
    assert.equal(summary.recordedSec, 5.7);
    assert.deepEqual(summary.fastForward, [{ reason: 'writing-notes', realSec: 3, playedSec: 0.8, atSec: 10.7 }]);
    assert.deepEqual(summary.requests, [{ step: 1, method: 'GET', path: '/data.json', status: 200, durationMs: 500, startedAtSec: 8.7, finishedAtSec: 9.2 }]);
  });

  // protects=a local app's writes to outside hosts are reported, and its writes to this machine are not; fails_when=a POST, PUT, PATCH or DELETE to an outside host is missing or miscounted, a loopback host or a GET is listed, or a host gets no warning line on stderr; no_claim=an outside host is one that does not resolve, standing in for a real one
  test('render lists the writes to outside hosts in summary.json and warns once per host', () => {
    // Arrange
    const file = path.join(run, 'summary.json');

    // Act
    const summary = JSON.parse(fs.readFileSync(file, 'utf8'));

    // Assert
    assert.deepEqual(summary.outsideWrites, [
      { host: 'bucket.example.invalid', method: 'PUT', count: 2 },
      { host: 'example.invalid', method: 'POST', count: 1 },
      { host: 'bucket.example.invalid', method: 'POST', count: 1 },
      { host: 'example.invalid', method: 'PATCH', count: 1 },
      { host: 'example.invalid', method: 'DELETE', count: 1 },
    ]);
    assert.deepEqual(rendered.stderr.trim().split('\n'), [
      'warning: the app sent writes to an outside host: bucket.example.invalid (PUT 2, POST 1)',
      'warning: the app sent writes to an outside host: example.invalid (POST 1, PATCH 1, DELETE 1)',
    ]);
  });

  // protects=hud-states.json describes what is drawn, the stills land on the video in the right regions, and render cleans up; fails_when=the badge or masked params are missing, a token of the run folder is in hud-states.json or summary.json, the band or panel colors are wrong, hud/ or .playwright-cli/ is left behind, or the HUD session stays open; no_claim=raw.webm is ffmpeg testsrc and the timeline is canned
  test('render draws the HUD over the video, writes hud-states.json and removes hud/ and .playwright-cli/', () => {
    // Arrange
    const mp4 = `${run}.mp4`;

    // Act
    const states = JSON.parse(fs.readFileSync(path.join(run, 'hud-states.json'), 'utf8'));
    const band = rgbAt(mp4, 9.0, 10, 10);
    const panel = rgbAt(mp4, 9.0, 1900, 1070);

    // Assert
    assert.deepEqual([states[0].kind, states[1].kind, states[2].kind, states.at(-1).kind], ['title', 'steps', 'step', 'summary']);
    assert.ok(states.some((s) => s.badge === '早送り: 観察を書いている 3.0 秒'), 'the notes fast-forward carries its badge');
    const finished = states.findLast((s) => s.kind === 'step');
    assert.deepEqual(finished.api.rows, [{ status: '200', method: 'GET', path: '/data.json', duration: '500ms', params: ['token=***', 'id=5'], moreParams: 0 }]);
    assert.deepEqual(states.at(-1).summary, [{ n: 1, title: 'Load data', result: '問題なし', note: 'GET /x?token=*** gave 200', videoTime: '00:08.1', api: '1 件' }]);
    // The canned folder holds raw URLs, as one from an older version does; none of them is drawn.
    assert.equal(states[0].card.goal, 'Render works without /login?token=***');
    for (const file of ['hud-states.json', 'summary.json']) assert.ok(!fs.readFileSync(path.join(run, file), 'utf8').includes('abc123'), file);
    assertColor(band, '#111827', 'top band at (10, 10)');
    assertColor(panel, '#0b1220', 'side panel at (1900, 1070)');
    assert.equal(fs.existsSync(path.join(run, 'hud')), false);
    assert.equal(fs.existsSync(path.join(run, '.playwright-cli')), false);
    assert.deepEqual(openSessions(path.basename(run)), []);
  });
});
