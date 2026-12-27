import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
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

/** Run the CLI without blocking, so two runs can overlap. Fails the test with its stderr unless it exits 0. */
function okAsync(...args) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CLI, ...args], { cwd: APP, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${args[0]} exited ${error.code}: ${stdout}${stderr}`));
      else resolve(stdout);
    });
  });
}

/** Wait for every operation to end before the first failure is thrown, so none outlives the test and its cleanup. */
async function allDone(operations) {
  const results = await Promise.allSettled(operations);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
  return results.map((result) => result.value);
}

/** Evaluate an expression in the recorded page through `pw` and return its value. */
function evalInPage(run, expression) {
  return JSON.parse(ok('pw', '--run', run, '--', '--raw', 'eval', expression).trim());
}

/** Page code that notes at each click, which ends the hold, how far the `--mark` box reaches around the clicked element. */
const WATCH_MARKS = `() => {
  window.marks = [];
  addEventListener('click', ({ target }) => {
    const mark = document.getElementById('__qa_video_evidence_mark')?.getBoundingClientRect();
    const box = target.getBoundingClientRect();
    window.marks.push([target.id, mark ? [box.left - mark.left, box.top - mark.top, mark.right - box.right, mark.bottom - box.bottom].map(Math.round) : 'no mark']);
  }, true);
}`;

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

/** Every file under a folder whose bytes hold `text`, as paths inside the folder. */
function filesHolding(folder, text) {
  return fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => fs.readFileSync(file).includes(text))
    .map((file) => path.relative(folder, file));
}

function ffprobe(file) {
  return JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }).stdout);
}

// Hooks are scoped to this suite so it also runs safely in one process with the other files (tests/index.js).
describe('demo app, end to end', () => {
  let server;
  let url;
  let out;
  let run;

  before(async () => {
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
    // A test that failed half way leaves its browser open.
    const plans = fs.readdirSync(out, { recursive: true }).filter((file) => path.basename(file) === 'plan.json');
    for (const plan of plans) qve(['pw', '--run', path.join(out, path.dirname(plan)), '--', 'close']);
    server?.kill();
    // QA_VIDEO_EVIDENCE_KEEP=1 keeps the run folder for a look at contact-sheet.jpg.
    if (out && !process.env.QA_VIDEO_EVIDENCE_KEEP) fs.rmSync(out, { recursive: true, force: true });
  });

  // protects=doctor passes on a machine that has every tool, and says which playwright-cli it found; fails_when=doctor exits non-zero, prints a missing item, or leaves out the path of playwright-cli with Node 24, playwright-cli 0.1.22 and ffmpeg with libx264 installed; no_claim=only this machine's tool set
  test('doctor exits 0 when node, playwright-cli, ffmpeg with libx264, ffprobe and page.screencast are present', () => {
    // Arrange
    const args = ['doctor'];

    // Act
    const result = qve(args);

    // Assert
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /^ok: .*playwright-cli \d\S* \(\/.+\/playwright-cli\)/);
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

  // protects=the exit code that decides whether to ask before recording a run that changes data; fails_when=a loopback URL exits 1, or an outside host or a string that is no URL exits 0; no_claim=hosts that resolve to loopback and outside addresses at once
  test('is-local exits 0 for a loopback URL and 1 for an outside host or a string that is no URL', () => {
    // Arrange
    const urls = ['http://127.0.0.1:3000/', 'http://[::1]:3000/', 'http://localhost:3000/', 'https://example.invalid/', 'nonsense'];

    // Act
    const exits = urls.map((target) => qve(['is-local', target]).status);

    // Assert
    assert.deepEqual(exits, [0, 0, 0, 1, 1]);
  });

  // protects=a bad plan stops open before any browser starts, one line per violation; fails_when=open exits other than 2, prints other than 2 lines, or leaves a session named after the plan; no_claim=none beyond protects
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
    assert.deepEqual(openSessions('demo app'), []);
    assert.deepEqual(fs.readdirSync(out), ['bad-plan.json']);
  });

  // protects=an open that fails cleans up its browser, because it never prints the run folder that names it; fails_when=open exits 0 on a page that does not load, or its browser stays open; no_claim=one kind of load failure (a port Chromium refuses)
  test('open on a URL that does not load exits 1 and leaves no browser open', () => {
    // Arrange
    const refused = 'http://127.0.0.1:9/';

    // Act
    const result = qve(['open', '--plan', PLAN, '--url', refused, '--out', out]);

    // Assert
    const folder = fs.readdirSync(out).findLast((name) => name.startsWith('demo-'));
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.deepEqual(openSessions(folder), []);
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
    const sessionsAfterStop = openSessions(path.basename(run));
    const mp4 = ok('render', '--run', run).trim();
    const sessionsAfterRender = openSessions(path.basename(run));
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
    assert.deepEqual(sessionsAfterStop, []);
    assert.deepEqual(sessionsAfterRender, []);
    assert.equal(fs.existsSync(path.join(run, 'hud')), false);
    assert.equal(fs.existsSync(path.join(APP, '.playwright-cli')), false);
    // verify accepts the mp4 and leaves the contact sheet.
    assert.equal(verified.status, 0, verified.stdout + verified.stderr);
    assert.ok(fs.existsSync(path.join(run, 'contact-sheet.jpg')));
  });

  // protects=the docs name exactly the files and folders a run leaves behind; fails_when=the run-folder list of SKILL.md or hud-layout.md leaves out an entry of the run folder, or names one that is not there, such as .playwright-cli/; no_claim=none beyond protects
  test('the run-folder lists of SKILL.md and hud-layout.md name exactly the entries of the verified run folder', () => {
    // Arrange
    assert.ok(run, 'the ja run above produced a run folder');
    const lists = ['SKILL.md', 'references/hud-layout.md'].map((file) => fs.readFileSync(path.join(SKILL, file), 'utf8').match(/^(?:- )?Run folder .*$/m)[0]);

    // Act
    const entries = fs.readdirSync(run, { withFileTypes: true }).map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
    // The first code span of a list is the run folder itself.
    const named = lists.map((list) => [...list.matchAll(/`([^`]+)`/g)].slice(1).map((m) => m[1]).sort());

    // Assert
    assert.deepEqual(named, [entries.sort(), entries.sort()]);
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

  // protects=two runs on one machine at the same time each record their own app and both render, with marks on a snapshot ref and a locator expression, the URLs in a console line and a note masked, no file with the raw token left in the run folder, and the write to an outside host in summary.json; fails_when=a mark is missing or off its target when the command runs, a target that is not found or has no box does not stop act with exit 2, one run closes, records or drains the other's browser, either verify is not 0, a session of either run stays open, the token of the console line or the note is in any file of the run folder, .playwright-cli/ is still there after stop, or outsideWrites misses the POST; no_claim=two runs from one demo server, started 1 s apart
  test('two runs started 1 second apart both verify, and neither leaves a session', async () => {
    // Arrange
    const marks = [];
    const leftByStop = [];
    const record = async () => {
      const folder = (await okAsync('open', '--plan', PLAN, '--url', url, '--out', out)).trim();
      await okAsync('pw', '--run', folder, '--', 'eval', WATCH_MARKS);
      const [, ref] = (await okAsync('pw', '--run', folder, '--', 'snapshot')).match(/button "Load data" \[ref=(\w+)\]/);
      await okAsync('record', '--run', folder);
      await okAsync('step', '--run', folder, '1');
      await okAsync('act', '--run', folder, '--text', 'Click Load', '--mark', 'Load', '--', 'click', ref);
      // The label repeats the button's text, so the mark must not become a second match.
      await okAsync('act', '--run', folder, '--text', 'Click Log a URL', '--mark', 'Log a URL', '--', 'click', "getByText('Log a URL')");
      await assert.rejects(
        okAsync('act', '--run', folder, '--text', 'Click Missing', '--mark', 'Missing', '--', 'click', "getByRole('button', { name: 'Missing' })"),
        /act exited 2: .*getByRole\('button', \{ name: 'Missing' \}\)[^]*does not match any elements[^]*snapshot ref[^]*CSS selector[^]*locator expression[^]*without --mark/i,
      );
      // The page has a <title> but does not render it, so there is no box to mark.
      await assert.rejects(okAsync('act', '--run', folder, '--text', 'Click Title', '--mark', 'Title', '--', 'click', 'title'), /act exited 2: mark not drawn on title/);
      marks.push(JSON.parse(await okAsync('pw', '--run', folder, '--', '--raw', 'eval', 'window.marks')));
      await okAsync('act', '--run', folder, '--text', 'Click Send outside', '--', 'click', '#send-outside');
      await okAsync('result', '--run', folder, '1', 'ok', '--note', 'GET /x?token=abc123 gave 200');
      const beforeStop = filesHolding(folder, 'abc123');
      await okAsync('stop', '--run', folder);
      // Looked at before render, which deletes the folder too.
      leftByStop.push({ beforeStop, playwrightCli: fs.existsSync(path.join(folder, '.playwright-cli')) });
      await okAsync('render', '--run', folder);
      await okAsync('verify', '--run', folder);
      return folder;
    };

    // Act
    const folders = await allDone([record(), sleep(1000).then(record)]);

    // Assert
    const summaries = folders.map((folder) => JSON.parse(fs.readFileSync(path.join(folder, 'summary.json'), 'utf8')));
    assert.deepEqual(summaries.map((s) => s.requests.map((r) => r.path)), [['/data.json', '/collect'], ['/data.json', '/collect']]);
    assert.deepEqual(summaries.map((s) => s.outsideWrites), Array(2).fill([{ host: 'example.invalid', method: 'POST', count: 1 }]));
    // Each mark was in the page, 4 px around its target, when the command ran.
    assert.deepEqual(marks, Array(2).fill([['load', [4, 4, 4, 4]], ['log-url', [4, 4, 4, 4]]]));
    for (const folder of folders) {
      const events = fs.readFileSync(path.join(folder, 'timeline.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
      const starts = events.filter((e) => e.type === 'act-start');
      // The two acts whose mark could not be drawn left no event, and the 1200 ms hold plays at real speed.
      assert.deepEqual(starts.map((e) => e.text), ['Click Load', 'Click Log a URL', 'Click Send outside']);
      assert.ok(events.find((e) => e.type === 'request').t - starts[0].t >= 1200, 'the hold is inside the act');
    }
    // The URLs inside the console line and the note are masked in both files that hold them.
    for (const file of folders.flatMap((folder) => [path.join(folder, 'timeline.jsonl'), path.join(folder, 'hud-states.json')])) {
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(text.includes('GET http://127.0.0.1/x?token=***&id=5 failed'), `${file} holds no masked console line`);
      assert.ok(text.includes('GET /x?token=*** gave 200'), `${file} holds no masked note`);
    }
    // playwright-cli logged the raw console line, stop deleted that log, and no file of the finished run holds the token.
    for (const { beforeStop, playwrightCli } of leftByStop) {
      assert.match(beforeStop.join(), /^\.playwright-cli\/console-[^,]+\.log$/);
      assert.equal(playwrightCli, false, 'stop left .playwright-cli/');
    }
    assert.deepEqual(folders.map((folder) => filesHolding(folder, 'abc123')), [[], []]);
    assert.deepEqual(folders.map((folder) => openSessions(path.basename(folder))), [[], []]);
  });

  // protects=opens in the same second get their own folder and browser, also when two folders under different --out folders have one name, a token in the plan stays out of the run folder, and a run given up before stop can be found and closed the way SKILL.md says; fails_when=the run's plan.json holds the token, two opens print one folder, two folders of one name share a browser, a folder name breaks <name>-<YYYYMMDD-HHMMSS>, pw -- list misses the open browser, or pw -- close leaves it open; no_claim=none beyond protects
  test('opens in the same second get separate runs, and pw list and pw close find and close an abandoned one', async () => {
    // Arrange: start early in a second, so both opens read the same stamp.
    const elsewhere = path.join(out, 'elsewhere');
    const plan = path.join(out, 'plan-with-url.json');
    fs.writeFileSync(plan, JSON.stringify({ ...JSON.parse(fs.readFileSync(PLAN, 'utf8')), goal: 'Open /login?token=abc123&tab=2' }));
    await sleep(1000 - (Date.now() % 1000));
    const args = ['open', '--plan', plan, '--url', url, '--out', out];

    // Act
    const folders = (await allDone([okAsync(...args), okAsync(...args)])).map((text) => text.trim());
    // A run folder of the same name under another --out folder, with a browser of its own.
    const twin = path.join(elsewhere, path.basename(folders[0]));
    fs.mkdirSync(twin, { recursive: true });
    fs.copyFileSync(path.join(folders[0], 'plan.json'), path.join(twin, 'plan.json'));
    ok('pw', '--run', twin, '--', 'open', 'about:blank');
    folders.push(twin);
    const sameName = openSessions(path.basename(twin));
    const listed = folders.map((folder) => ok('pw', '--run', folder, '--', 'list'));
    // The temp folder is a symlink on macOS: `/var/…` and `/private/var/…` must name one session.
    for (const folder of folders) ok('pw', '--run', fs.realpathSync.native(folder), '--', 'close');

    // Assert
    assert.notEqual(folders[0], folders[1]);
    assert.equal(new Set(sameName).size, 2, `the run in ${out} and the one in ${elsewhere}: ${sameName}`);
    for (const [k, folder] of folders.entries()) {
      assert.match(path.basename(folder), /^demo-\d{8}-\d{6}$/);
      assert.equal(JSON.parse(fs.readFileSync(path.join(folder, 'plan.json'), 'utf8')).goal, 'Open /login?token=***&tab=2');
      assert.ok(listed[k].includes(`- qa-video-evidence-${path.basename(folder)}-`), listed[k]);
      assert.deepEqual(openSessions(path.basename(folder)), []);
    }
  });
});
