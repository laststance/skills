#!/usr/bin/env node
/**
 * qa-video-evidence CLI. Holds every I/O of the skill: `playwright-cli`,
 * `ffmpeg`, `ffprobe` and the run folder. The logic lives in the pure
 * modules: `timeline.mjs` (segments, HUD states, summary), `mask.mjs` and
 * `hud.mjs`.
 *
 * Record commands append events to `<run>/timeline.jsonl`. Browser events
 * (requests, responses, console) are queued by listeners on
 * `page.context().__qaVideoEvidence` and drained by `step`, `act`, `result`
 * and `stop`, which mask URLs on the way to disk.
 *
 * Every `playwright-cli` call uses session `qa-video-evidence` (the app) or
 * `qa-video-evidence-hud` (HUD stills, doctor) and runs with `cwd` = the run
 * folder, so `.playwright-cli/` never lands in the project.
 *
 * Usage: node qa-video-evidence.mjs <command> [options]; see SKILL.md.
 */

import { spawnSync } from 'node:child_process';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { hudHtml } from './hud.mjs';
import { maskUrl } from './mask.mjs';
import { FPS, INTRO_SEC, SUMMARY_SEC, buildHudStates, buildSegments, buildSummary, frameSegments, parseTimeline, validatePlan } from './timeline.mjs';

const SESSION = 'qa-video-evidence';
const HUD_SESSION = 'qa-video-evidence-hud';
const APP_VIEWPORT = { width: 1280, height: 800 };
const HUD_VIEWPORT = { width: 1920, height: 1080 };
/** Commands whose first argument is the element `--mark` boxes. */
const MARKABLE = new Set(['click', 'dblclick', 'fill', 'hover', 'select', 'check', 'uncheck', 'drag']);
const MARK_HOLD_MS = 1200;
const AFTER_ACT_MS = 1000;
const MAX_BUFFER = 256 * 1024 * 1024;

const USAGE = `usage: node qa-video-evidence.mjs <command>
  doctor
  is-local <url>
  open --plan <file> --url <url> [--out <dir>]
  pw --run <dir> -- <playwright-cli args>
  record --run <dir>
  step --run <dir> <n>
  doing --run <dir> "<text>"
  check --run <dir> <i> start|pass|fail [--note "<text>"]
  act --run <dir> --text "<text>" [--mark "<label>"] -- <playwright-cli args>
  prep --run <dir> start|end
  result --run <dir> <n> ok|ng|skipped [--note "<text>"]
  stop --run <dir>
  render --run <dir> [--lang ja|en]
  verify --run <dir>`;

/** A bad command line: printed as is, exit 2. */
class UsageError extends Error {}

// --- browser-side code (run through `playwright-cli run-code`, no require, no process) ---

/** Attach the listeners that queue requests, responses and console lines on the context. */
const ATTACH_CODE = `async page => {
  const context = page.context();
  if (context.__qaVideoEvidence) return 'attached';
  const state = { queue: [], ids: new WeakMap(), next: 1, firstFrameMs: null };
  context.__qaVideoEvidence = state;
  const idOf = (request) => {
    if (!state.ids.has(request)) state.ids.set(request, state.next++);
    return state.ids.get(request);
  };
  context.on('request', (request) => state.queue.push({ t: Date.now(), type: 'request', id: idOf(request), method: request.method(), url: request.url(), resourceType: request.resourceType() }));
  context.on('requestfinished', async (request) => {
    const t = Date.now();
    const response = await request.response().catch(() => null);
    state.queue.push({ t, type: 'response', id: idOf(request), status: response ? response.status() : null, failed: false });
  });
  context.on('requestfailed', (request) => state.queue.push({ t: Date.now(), type: 'response', id: idOf(request), status: null, failed: true }));
  context.on('console', (message) => {
    const level = message.type();
    if (level === 'error' || level === 'warning') state.queue.push({ t: Date.now(), type: 'console', level, text: message.text() });
  });
  context.on('weberror', (webError) => {
    const error = webError.error();
    state.queue.push({ t: Date.now(), type: 'console', level: 'error', text: String(error && error.message ? error.message : error) });
  });
  return 'attached';
}`;

/** Hand over and clear the queued browser events. */
const DRAIN_CODE = `async page => {
  const state = page.context().__qaVideoEvidence;
  return state ? state.queue.splice(0) : [];
}`;

/** Save first.png, drop everything queued so far, start the screencast and return its first frame's epoch ms. */
function recordCode(raw, first) {
  return `async page => {
  const state = page.context().__qaVideoEvidence;
  if (!state) throw new Error('no qa-video-evidence listeners in this session: run open first');
  await page.screenshot({ path: ${JSON.stringify(first)} });
  state.queue.length = 0;
  state.firstFrameMs = null;
  await page.screencast.start({
    path: ${JSON.stringify(raw)},
    size: { width: ${APP_VIEWPORT.width}, height: ${APP_VIEWPORT.height} },
    fps: ${FPS},
    onFrame: ({ timestamp }) => { if (state.firstFrameMs === null) state.firstFrameMs = timestamp; },
  });
  const deadline = Date.now() + 5000;
  while (state.firstFrameMs === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  return state.firstFrameMs;
}`;
}

/** Draw the orange box and label chip on the target. Resolves targets the way playwright-cli does: a snapshot ref or a selector. */
function markCode(target, label) {
  return `async page => {
  const target = ${JSON.stringify(target)};
  const locator = (/^(f\\d+)?e\\d+$/.test(target) ? page.locator('aria-ref=' + target) : page.locator(target)).first();
  await locator.scrollIntoViewIfNeeded({ timeout: 3000 });
  const box = await locator.boundingBox({ timeout: 3000 });
  if (!box) return false;
  await page.evaluate(({ box, label }) => {
    const old = document.getElementById('__qa_video_evidence_mark');
    if (old) old.remove();
    const mark = document.createElement('div');
    mark.id = '__qa_video_evidence_mark';
    Object.assign(mark.style, {
      position: 'fixed', left: (box.x - 4) + 'px', top: (box.y - 4) + 'px',
      width: (box.width + 8) + 'px', height: (box.height + 8) + 'px',
      border: '3px solid #f59e0b', borderRadius: '6px', boxSizing: 'border-box',
      pointerEvents: 'none', zIndex: '2147483647',
    });
    const chip = document.createElement('div');
    chip.textContent = label;
    Object.assign(chip.style, {
      position: 'absolute', left: '-3px', background: '#f59e0b', color: '#111827',
      font: '600 14px/1.2 system-ui, sans-serif', padding: '3px 8px', borderRadius: '4px', whiteSpace: 'nowrap',
    });
    // The chip sits above the box, or below it when the box touches the top edge.
    if (box.y > 32) chip.style.bottom = 'calc(100% + 4px)';
    else chip.style.top = 'calc(100% + 4px)';
    mark.appendChild(chip);
    document.documentElement.appendChild(mark);
  }, { box, label: ${JSON.stringify(label)} });
  return true;
}`;
}

/**
 * End an act in one round trip: remove the mark (a navigation may already
 * have removed it with the page), drain the queue, and return that moment as
 * the act's end so the next round trip is not recorded as real time.
 */
const FINISH_ACT_CODE = `async page => {
  await page.evaluate(() => { const mark = document.getElementById('__qa_video_evidence_mark'); if (mark) mark.remove(); }).catch(() => {});
  const state = page.context().__qaVideoEvidence;
  const events = state ? state.queue.splice(0) : [];
  return { events, at: Date.now() };
}`;

/** Drain the queue, note the stop moment, save last.png and stop the screencast. */
function stopCode(last) {
  return `async page => {
  const state = page.context().__qaVideoEvidence;
  const events = state ? state.queue.splice(0) : [];
  const stoppedAt = Date.now();
  await page.screenshot({ path: ${JSON.stringify(last)} }).catch(() => {});
  await page.screencast.stop();
  return { events, stoppedAt };
}`;
}

/** Load each still's HTML and save it as a transparent PNG. */
function drawCode(jobs) {
  return `async page => {
  const jobs = ${JSON.stringify(jobs)};
  for (const job of jobs) {
    await page.setContent(job.html);
    await page.screenshot({ path: job.path, omitBackground: true });
  }
  return jobs.length;
}`;
}

// --- process helpers ---

/** Run `playwright-cli -s=<session> ...args` in `cwd`. */
function playwright(session, cwd, args, stdio = 'pipe') {
  const result = spawnSync('playwright-cli', [`-s=${session}`, ...args], { cwd, encoding: 'utf8', stdio, maxBuffer: MAX_BUFFER });
  if (result.error) throw new Error(`playwright-cli: ${result.error.message}`);
  return result;
}

/** Throw with the tool's own output when a command failed. */
function mustSucceed(result, what) {
  if (result.status !== 0) throw new Error(`${what} failed (exit ${result.status}): ${`${result.stdout ?? ''}${result.stderr ?? ''}`.trim()}`);
  return result;
}

/** Run browser-side code in a session and return its JSON result (`--raw` prints only the value). */
function runCode(session, cwd, code) {
  const result = mustSucceed(playwright(session, cwd, ['--raw', 'run-code', code]), 'playwright-cli run-code');
  const out = result.stdout.trim();
  return out === '' ? undefined : JSON.parse(out);
}

/** Run ffmpeg or ffprobe and throw with its stderr on failure. */
function media(tool, args) {
  const result = spawnSync(tool, args, { encoding: 'utf8', maxBuffer: MAX_BUFFER });
  if (result.error) throw new Error(`${tool}: ${result.error.message}`);
  return mustSucceed(result, tool);
}

/** Write a playwright-cli config that fixes the viewport (resize does not resize the recording). */
function writeConfig(file, viewport) {
  fs.writeFileSync(file, `${JSON.stringify({ browser: { contextOptions: { viewport } } }, null, 2)}\n`);
}

// --- run folder helpers ---

/** Split argv at the first `--`: options before it, a passed-through command after it. */
function splitAtDashes(argv) {
  const at = argv.indexOf('--');
  return at === -1 ? { head: argv, rest: [] } : { head: argv.slice(0, at), rest: argv.slice(at + 1) };
}

/** Parse options strictly; a bad option is a usage error. */
function parse(argv, options) {
  try {
    return parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(error.message);
  }
}

/** The run folder from `--run`, checked to be one `open` made. */
function runFolder(flag) {
  if (!flag) throw new UsageError('missing --run <dir> (the folder open printed)');
  const run = path.resolve(flag);
  if (!fs.existsSync(path.join(run, 'plan.json'))) throw new UsageError(`not a run folder (no plan.json): ${run}`);
  return run;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readEvents(run) {
  const file = path.join(run, 'timeline.jsonl');
  return fs.existsSync(file) ? parseTimeline(fs.readFileSync(file, 'utf8')) : [];
}

/** Append events to timeline.jsonl, one JSON object per line. */
function append(run, ...events) {
  if (events.length === 0) return;
  fs.appendFileSync(path.join(run, 'timeline.jsonl'), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
}

/** Mask a drained browser event's URL before it is written. */
function masked(event) {
  return event.type === 'request' ? { ...event, url: maskUrl(event.url) } : event;
}

/** Drain the session's queue, masked. */
function drained(run) {
  return runCode(SESSION, run, DRAIN_CODE).map(masked);
}

/** A 1-based step number inside the plan. */
function stepNumber(text, plan) {
  const n = Number(text);
  if (!Number.isInteger(n) || n < 1 || n > plan.steps.length) throw new UsageError(`step must be 1-${plan.steps.length} (got ${JSON.stringify(text)})`);
  return n;
}

/** One of the allowed words, else a usage error naming them. */
function oneOf(text, allowed, what) {
  if (!allowed.includes(text)) throw new UsageError(`${what} must be ${allowed.join(', ')} (got ${JSON.stringify(text)})`);
  return text;
}

/** `YYYYMMDD-HHMMSS` in local time, for run folder and mp4 names. */
function stamp(date) {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

/** Output folder: --out, else $QA_VIDEO_EVIDENCE_DIR, else ~/qa-video-evidence/<git top level name>/. */
function outDir(flag) {
  if (flag) return path.resolve(flag);
  if (process.env.QA_VIDEO_EVIDENCE_DIR) return path.resolve(process.env.QA_VIDEO_EVIDENCE_DIR);
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  const project = top.status === 0 ? path.basename(top.stdout.trim()) : path.basename(process.cwd());
  return path.join(os.homedir(), 'qa-video-evidence', project);
}

// --- commands ---

/** Check the tools a run needs; one line per missing item. */
async function doctor() {
  const problems = [];
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) problems.push(`node: need 20 or newer (found ${process.versions.node})`);
  const pw = spawnSync('playwright-cli', ['--version'], { encoding: 'utf8' });
  const hasPlaywright = !pw.error && pw.status === 0;
  if (!hasPlaywright) problems.push('playwright-cli: not on PATH');
  const ffmpeg = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8', maxBuffer: MAX_BUFFER });
  if (ffmpeg.error) problems.push('ffmpeg: not on PATH');
  else if (!ffmpeg.stdout.includes('libx264')) problems.push('ffmpeg: no libx264 encoder');
  const ffprobe = spawnSync('ffprobe', ['-version'], { encoding: 'utf8' });
  if (ffprobe.error) problems.push('ffprobe: not on PATH');
  // page.screencast is checked in a throwaway session, only when playwright-cli runs at all.
  if (hasPlaywright) {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-video-evidence-doctor-'));
    try {
      mustSucceed(playwright(HUD_SESSION, scratch, ['open', 'about:blank']), 'playwright-cli open');
      const kind = runCode(HUD_SESSION, scratch, 'async page => typeof (page.screencast && page.screencast.start)');
      if (kind !== 'function') problems.push(`playwright-cli: page.screencast.start is ${kind}, not a function`);
    } catch (error) {
      problems.push(`playwright-cli: ${error.message.split('\n')[0]}`);
    } finally {
      playwright(HUD_SESSION, scratch, ['close']);
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
  for (const line of problems) console.log(line);
  if (problems.length === 0) console.log(`ok: node ${process.versions.node}, playwright-cli ${pw.stdout.trim()}, ffmpeg with libx264, ffprobe, page.screencast`);
  return problems.length === 0 ? 0 : 1;
}

/** Whether one resolved address is a loopback address. */
function isLoopback({ address, family }) {
  if (family === 4) return address.startsWith('127.');
  return address === '::1' || /^::ffff:127\./i.test(address);
}

/** Exit 0 only when every address the URL's host resolves to is loopback. */
async function isLocal(argv) {
  const { positionals } = parse(argv, {});
  if (positionals.length !== 1) throw new UsageError('usage: is-local <url>');
  let host;
  try {
    host = new URL(positionals[0]).hostname.replace(/^\[(.*)\]$/, '$1');
  } catch {
    console.log(`not local: ${positionals[0]} is not a URL`);
    return 1;
  }
  const addresses = await dns.lookup(host, { all: true }).catch(() => []);
  const local = addresses.length > 0 && addresses.every(isLoopback);
  console.log(`${local ? 'local' : 'not local'}: ${host} -> ${addresses.map((a) => a.address).join(', ') || 'unresolved'}`);
  return local ? 0 : 1;
}

/** Check the plan, create the run folder, open the 1280×800 session and attach the listeners. */
async function open(argv) {
  const { values } = parse(argv, { plan: { type: 'string' }, url: { type: 'string' }, out: { type: 'string' } });
  if (!values.plan || !values.url) throw new UsageError('usage: open --plan <file> --url <url> [--out <dir>]');
  let plan;
  try {
    plan = readJson(values.plan);
  } catch (error) {
    console.error(`plan: ${error.message}`);
    return 2;
  }
  const errors = validatePlan(plan);
  if (errors.length > 0) {
    for (const line of errors) console.error(line);
    return 2;
  }
  const run = path.join(outDir(values.out), `${plan.name}-${stamp(new Date())}`);
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
  writeConfig(path.join(run, 'cli.config.json'), APP_VIEWPORT);
  // A session left open by an earlier run would keep its old listeners.
  playwright(SESSION, run, ['close']);
  mustSucceed(playwright(SESSION, run, ['open', '--config=cli.config.json', values.url]), 'playwright-cli open');
  runCode(SESSION, run, ATTACH_CODE);
  console.log(run);
  return 0;
}

/** Pass a command through to the session with no timeline event. */
async function pw(argv) {
  const { head, rest } = splitAtDashes(argv);
  const { values } = parse(head, { run: { type: 'string' } });
  const run = runFolder(values.run);
  if (rest.length === 0) throw new UsageError('usage: pw --run <dir> -- <playwright-cli args>');
  return playwright(SESSION, run, rest, 'inherit').status ?? 1;
}

/** Save first.png, start raw.webm and write video-start at the first frame's time. */
async function record(argv) {
  const { values } = parse(argv, { run: { type: 'string' } });
  const run = runFolder(values.run);
  const firstFrameMs = runCode(SESSION, run, recordCode(path.join(run, 'raw.webm'), path.join(run, 'first.png')));
  if (typeof firstFrameMs !== 'number') throw new Error('page.screencast sent no frame within 5 s');
  const epochMs = Math.round(firstFrameMs);
  append(run, { t: epochMs, type: 'video-start', epochMs });
  return 0;
}

/** Start step n. */
async function step(argv) {
  const { values, positionals } = parse(argv, { run: { type: 'string' } });
  const run = runFolder(values.run);
  const n = stepNumber(positionals[0], readJson(path.join(run, 'plan.json')));
  append(run, ...drained(run), { t: Date.now(), type: 'step', n });
  return 0;
}

/** Set the 今していること line. */
async function doing(argv) {
  const { values, positionals } = parse(argv, { run: { type: 'string' } });
  const run = runFolder(values.run);
  if (positionals.length === 0) throw new UsageError('usage: doing --run <dir> "<text>"');
  append(run, { t: Date.now(), type: 'doing', text: positionals.join(' ') });
  return 0;
}

/** Set the state of check i of the current step. */
async function check(argv) {
  const { values, positionals } = parse(argv, { run: { type: 'string' }, note: { type: 'string' } });
  const run = runFolder(values.run);
  const plan = readJson(path.join(run, 'plan.json'));
  const state = oneOf(positionals[1], ['start', 'pass', 'fail'], 'check state');
  const current = readEvents(run).findLast((e) => e.type === 'step')?.n;
  if (current === undefined) throw new UsageError('no step started: run step <n> first');
  const count = plan.steps[current - 1].checks.length;
  const i = Number(positionals[0]);
  if (!Number.isInteger(i) || i < 1 || i > count) throw new UsageError(`step ${current} has checks 1-${count} (got ${JSON.stringify(positionals[0])})`);
  append(run, { t: Date.now(), type: 'check', i, state, ...(values.note ? { note: values.note } : {}) });
  return 0;
}

/** Run a playwright-cli command as an 操作 of the current step, at real speed. */
async function act(argv) {
  const { head, rest } = splitAtDashes(argv);
  const { values } = parse(head, { run: { type: 'string' }, text: { type: 'string' }, mark: { type: 'string' } });
  const run = runFolder(values.run);
  if (!values.text || rest.length === 0) throw new UsageError('usage: act --run <dir> --text "<text>" [--mark "<label>"] -- <playwright-cli args>');
  const marking = values.mark !== undefined;
  if (marking && !MARKABLE.has(rest[0])) throw new UsageError(`--mark works only with ${[...MARKABLE].join(', ')} (got ${rest[0]})`);
  if (marking && !rest[1]) throw new UsageError(`--mark needs a target after ${rest[0]}`);
  append(run, { t: Date.now(), type: 'act-start', text: values.text, ...(marking ? { mark: values.mark } : {}) });
  if (marking) {
    // A mark that cannot be drawn is noted and the 操作 still runs.
    try {
      if (!runCode(SESSION, run, markCode(rest[1], values.mark))) console.error(`mark not drawn: ${rest[1]} has no box`);
    } catch (error) {
      console.error(`mark not drawn: ${error.message.split('\n')[0]}`);
    }
    await sleep(MARK_HOLD_MS);
  }
  const exitCode = playwright(SESSION, run, rest, 'inherit').status ?? 1;
  await sleep(AFTER_ACT_MS);
  const { events, at } = runCode(SESSION, run, FINISH_ACT_CODE);
  append(run, ...events.map(masked), { t: at, type: 'act-end', exitCode });
  return exitCode;
}

/** Mark setup that is not an 操作. */
async function prep(argv) {
  const { values, positionals } = parse(argv, { run: { type: 'string' } });
  const run = runFolder(values.run);
  const state = oneOf(positionals[0], ['start', 'end'], 'prep state');
  append(run, { t: Date.now(), type: 'prep', state });
  return 0;
}

/** Set step n's result. */
async function result(argv) {
  const { values, positionals } = parse(argv, { run: { type: 'string' }, note: { type: 'string' } });
  const run = runFolder(values.run);
  const n = stepNumber(positionals[0], readJson(path.join(run, 'plan.json')));
  const outcome = oneOf(positionals[1], ['ok', 'ng', 'skipped'], 'result');
  append(run, ...drained(run), { t: Date.now(), type: 'result', n, result: outcome, ...(values.note ? { note: values.note } : {}) });
  return 0;
}

/** Save last.png, stop raw.webm and close the session. */
async function stop(argv) {
  const { values } = parse(argv, { run: { type: 'string' } });
  const run = runFolder(values.run);
  const { events, stoppedAt } = runCode(SESSION, run, stopCode(path.join(run, 'last.png')));
  append(run, ...events.map(masked), { t: stoppedAt, type: 'video-stop' });
  mustSucceed(playwright(SESSION, run, ['close']), 'playwright-cli close');
  return 0;
}

/** Seconds of video in a file. */
function probeDuration(file) {
  return Number(media('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).stdout.trim());
}

/** A card background: the run's own screenshot, else the first or last frame of raw.webm. */
function cardBackground(run, hud, name, raw) {
  const own = path.join(run, name);
  if (fs.existsSync(own)) return own;
  const out = path.join(hud, name);
  const args = name === 'first.png' ? ['-i', raw, '-frames:v', '1'] : ['-sseof', '-1', '-i', raw, '-update', '1'];
  media('ffmpeg', ['-v', 'error', '-y', ...args, out]);
  return out;
}

/** Draw every HUD state to a PNG in the throwaway HUD session; returns the PNG paths in state order. */
function drawStills(run, hud, states) {
  const jobs = states.map((state, k) => ({ path: path.join(hud, `${String(k).padStart(5, '0')}.png`), html: hudHtml(state) }));
  writeConfig(path.join(hud, 'cli.config.json'), HUD_VIEWPORT);
  fs.writeFileSync(path.join(hud, 'draw.js'), drawCode(jobs));
  playwright(HUD_SESSION, run, ['close']);
  try {
    mustSucceed(playwright(HUD_SESSION, run, ['open', '--config=hud/cli.config.json', 'about:blank']), 'playwright-cli open (HUD)');
    mustSucceed(playwright(HUD_SESSION, run, ['--raw', 'run-code', '--filename=hud/draw.js']), 'drawing HUD stills');
  } finally {
    playwright(HUD_SESSION, run, ['close']);
  }
  return jobs.map((job) => job.path);
}

/** An ffconcat list that shows each still for its state's span (the last entry repeats so its duration counts). */
function writeStillList(hud, states, stills) {
  const quoted = (file) => `'${file.replaceAll("'", "'\\''")}'`;
  const lines = ['ffconcat version 1.0'];
  states.forEach((state, k) => lines.push(`file ${quoted(stills[k])}`, `duration ${(state.toSec - state.fromSec).toFixed(6)}`));
  lines.push(`file ${quoted(stills.at(-1))}`);
  const list = path.join(hud, 'stills.ffconcat');
  fs.writeFileSync(list, `${lines.join('\n')}\n`);
  return list;
}

/**
 * The filter graph: retime raw.webm segment by segment to whole frame counts,
 * pad it into the app box, put it between the card backgrounds, and lay the
 * HUD stills over everything.
 */
function filterGraph(segments, rawSec) {
  const zeroMs = segments[0].srcStartMs;
  const framed = frameSegments(segments).filter((s) => s.endFrame > s.startFrame);
  const parts = [`[0:v]setpts=PTS-STARTPTS,split=${framed.length}${framed.map((_, i) => `[r${i}]`).join('')}`];
  framed.forEach((s, i) => {
    const frames = s.endFrame - s.startFrame;
    // A segment past the end of raw.webm keeps at least two source frames; tpad holds the last one.
    const end = Math.min((s.srcEndMs - zeroMs) / 1000, rawSec);
    const start = Math.min((s.srcStartMs - zeroMs) / 1000, Math.max(0, end - 2 / FPS));
    const stretch = frames / FPS / (end - start);
    parts.push(
      `[r${i}]trim=start=${start.toFixed(6)}:end=${end.toFixed(6)},setpts=(PTS-STARTPTS)*${stretch.toFixed(9)},fps=${FPS},` +
        `tpad=stop_mode=clone:stop_duration=${Math.ceil(frames / FPS) + 1},trim=end_frame=${frames},setpts=PTS-STARTPTS,format=yuv420p,setsar=1[s${i}]`,
    );
  });
  const card = (input, frames, label) =>
    `[${input}:v]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1,fps=${FPS},trim=end_frame=${frames},setpts=PTS-STARTPTS,format=yuv420p[${label}]`;
  const total = (INTRO_SEC + SUMMARY_SEC) * FPS + framed.at(-1).endFrame;
  parts.push(
    `${framed.map((_, i) => `[s${i}]`).join('')}concat=n=${framed.length}:v=1:a=0,pad=1920:1080:0:280:color=black[rec]`,
    card(1, INTRO_SEC * FPS, 'intro'),
    card(2, SUMMARY_SEC * FPS, 'outro'),
    '[intro][rec][outro]concat=n=3:v=1:a=0[base]',
    // The repeated last ffconcat entry runs long at EOF; the base stream sets the length.
    `[3:v]fps=${FPS},trim=end_frame=${total},format=rgba[hud]`,
    // Both inputs hold exactly `total` frames; with eof_action=repeat overlay emits one more.
    '[base][hud]overlay=0:0:shortest=1,format=yuv420p[out]',
  );
  return parts.join(';\n');
}

/** Write the mp4, summary.json and hud-states.json; delete hud/. */
async function render(argv) {
  const { values } = parse(argv, { run: { type: 'string' }, lang: { type: 'string' } });
  const run = runFolder(values.run);
  const plan = readJson(path.join(run, 'plan.json'));
  const lang = oneOf(values.lang ?? plan.lang, ['ja', 'en'], '--lang');
  const events = readEvents(run);
  const segments = buildSegments(events);
  const mp4 = `${run}.mp4`;
  const states = buildHudStates({ plan, events, segments, lang });
  const summary = buildSummary({ plan, events, segments, mp4 });
  const raw = path.join(run, 'raw.webm');
  const hud = path.join(run, 'hud');
  fs.rmSync(hud, { recursive: true, force: true });
  fs.mkdirSync(hud);
  try {
    const rawSec = probeDuration(raw);
    const first = cardBackground(run, hud, 'first.png', raw);
    const last = cardBackground(run, hud, 'last.png', raw);
    const list = writeStillList(hud, states, drawStills(run, hud, states));
    media('ffmpeg', [
      '-v', 'error', '-y',
      '-i', raw,
      '-loop', '1', '-framerate', String(FPS), '-t', String(INTRO_SEC + 1), '-i', first,
      '-loop', '1', '-framerate', String(FPS), '-t', String(SUMMARY_SEC + 1), '-i', last,
      '-f', 'concat', '-safe', '0', '-i', list,
      '-filter_complex', filterGraph(segments, rawSec),
      '-map', '[out]', '-an',
      '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-movflags', '+faststart',
      mp4,
    ]);
  } finally {
    fs.rmSync(hud, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(run, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  fs.writeFileSync(path.join(run, 'hud-states.json'), `${JSON.stringify(states, null, 2)}\n`);
  console.log(mp4);
  return 0;
}

/** Output frames for the contact sheet: the middle of each step's last still, then the summary card. */
function contactFrames(states) {
  const picks = [];
  const lastOfStep = new Map();
  for (const state of states) if (state.kind === 'step' && state.step) lastOfStep.set(state.step.n, state);
  for (const n of [...lastOfStep.keys()].sort((a, b) => a - b)) picks.push(lastOfStep.get(n));
  picks.push(states.at(-1));
  return picks.map((s) => Math.floor(((s.fromSec + s.toSec) / 2) * FPS));
}

/** ffprobe the mp4 against the output spec and write contact-sheet.jpg. */
async function verify(argv) {
  const { values } = parse(argv, { run: { type: 'string' } });
  const run = runFolder(values.run);
  const summary = readJson(path.join(run, 'summary.json'));
  const states = readJson(path.join(run, 'hud-states.json'));
  const probe = JSON.parse(media('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', summary.mp4]).stdout);
  const video = probe.streams.filter((s) => s.codec_type === 'video');
  const audio = probe.streams.filter((s) => s.codec_type === 'audio');
  const duration = Number(probe.format.duration);
  const checks = [
    ['one video stream', video.length === 1],
    ['codec h264', video[0]?.codec_name === 'h264'],
    ['size 1920x1080', video[0]?.width === 1920 && video[0]?.height === 1080],
    ['30 fps', video[0]?.r_frame_rate === `${FPS}/1`],
    ['pixel format yuv420p', video[0]?.pix_fmt === 'yuv420p'],
    ['no audio', audio.length === 0],
    [`duration ${duration.toFixed(3)} s within 0.1 s of summary.json ${summary.durationSec} s`, Math.abs(duration - summary.durationSec) <= 0.1],
  ];
  for (const [what, ok] of checks) console.log(`${ok ? 'ok' : 'FAIL'}: ${what}`);
  const frames = contactFrames(states);
  const columns = frames.length <= 4 ? 2 : 3;
  const sheet = path.join(run, 'contact-sheet.jpg');
  media('ffmpeg', [
    '-v', 'error', '-y', '-i', summary.mp4,
    '-vf', `select='${frames.map((f) => `eq(n,${f})`).join('+')}',scale=960:540,tile=${columns}x${Math.ceil(frames.length / columns)}:padding=8:color=0x111827`,
    '-frames:v', '1', '-fps_mode', 'vfr', '-q:v', '2', sheet,
  ]);
  console.log(`contact sheet: ${sheet}`);
  return checks.every(([, ok]) => ok) ? 0 : 1;
}

const COMMANDS = { doctor, 'is-local': isLocal, open, pw, record, step, doing, check, act, prep, result, stop, render, verify };

/** Dispatch a command; usage errors exit 2, failures exit 1 with one message line. */
async function main([name, ...argv]) {
  const command = COMMANDS[name];
  if (!command) {
    console.error(USAGE);
    return 2;
  }
  try {
    return await command(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      return 2;
    }
    console.error(`qa-video-evidence ${name}: ${error.message}`);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
