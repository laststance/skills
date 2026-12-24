/**
 * Pure timeline logic for qa-video-evidence: `timeline.jsonl` events in,
 * video segments, HUD states and `summary.json` out. No I/O, no clock.
 *
 * Event (one JSON object per line, each with `t` in epoch ms), keyed on `type`:
 *   video-start {epochMs} | video-stop | step {n} | doing {text}
 *   check {i, state, note?} | prep {state} | act-start {text, mark?} | act-end {exitCode}
 *   request {id, method, url, resourceType} | response {id, status, failed}
 *   console {level, text} | result {n, result, note?}
 *
 * Segment: `{ kind: 'real' | 'idle', srcStartMs, srcEndMs, playedSec, reason? }`.
 * `srcStartMs` / `srcEndMs` are epoch ms on the recording's clock; `reason` is
 * present only on an idle segment that is fast-forwarded (it carries a badge).
 */

import { API_LAYOUT, LABELS, fill } from './hud.mjs';
import { queryLines, urlPath } from './mask.mjs';

/** Output frame rate. */
export const FPS = 30;
/** Title card length in seconds. */
export const TITLE_SEC = 4;
/** Step list card length in seconds. */
export const STEPS_SEC = 4;
/** Summary card length in seconds. */
export const SUMMARY_SEC = 5;
/** Output time where the recording starts: title card + step list card. */
export const INTRO_SEC = TITLE_SEC + STEPS_SEC;

/** Idle stretches at least this long are fast-forwarded. */
const FAST_FORWARD_FROM_SEC = 1.0;
/** Resource types that show in the API panel and count as API calls. */
const API_TYPES = new Set(['fetch', 'xhr']);
/** Methods that change data on the host that receives them. */
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_CONSOLE_LINES = 6;
const MAX_CONSOLE_CHARS = 120;
const MAX_PATH_CHARS = 34;

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Character count by code point, so `≤ 80 chars` means what a reader sees. */
function chars(text) {
  return [...text].length;
}

/** Cut `text` to `max` characters, the last one becoming `…`. */
function cut(text, max) {
  return chars(text) > max ? `${[...text].slice(0, max - 1).join('')}…` : text;
}

/** Round to 3 decimals, the precision of every `*Sec` field. */
function round3(sec) {
  return Math.round(sec * 1000) / 1000;
}

/** Whether a value is a string of 1..max characters. */
function isText(value, max) {
  return typeof value === 'string' && value.length > 0 && chars(value) <= max;
}

/**
 * Check a plan against the limits of `references/plan-format.md`.
 *
 * Called by the CLI's `open` before any browser starts: a non-empty result
 * makes `open` print each line and exit 2.
 *
 * @param plan - Parsed `plan.json`.
 * @returns One human-readable line per violation; empty when the plan is valid.
 *
 * @example
 * ```js
 * validatePlan({ ...plan, name: 'demo app', steps: [] });
 * // ['name: must match ^[a-z0-9][a-z0-9-]{0,63}$ (got "demo app")', 'steps: must have 1-8 steps (got 0)']
 * ```
 */
export function validatePlan(plan) {
  if (plan === null || typeof plan !== 'object' || Array.isArray(plan)) return ['plan: must be a JSON object'];
  const errors = [];
  if (typeof plan.name !== 'string' || !NAME_PATTERN.test(plan.name)) {
    errors.push(`name: must match ${NAME_PATTERN.source} (got ${JSON.stringify(plan.name)})`);
  }
  if (plan.lang !== 'ja' && plan.lang !== 'en') errors.push(`lang: must be "ja" or "en" (got ${JSON.stringify(plan.lang)})`);
  if (!isText(plan.title, 80)) errors.push('title: must be 1-80 characters');
  if (!isText(plan.goal, 120)) errors.push('goal: must be 1-120 characters');
  const env = plan.environment;
  if (!Array.isArray(env) || env.length < 1 || env.length > 3 || !env.every((line) => isText(line, 200))) {
    errors.push('environment: must be 1-3 non-empty lines');
  }
  if (!Array.isArray(plan.steps) || plan.steps.length < 1 || plan.steps.length > 8) {
    errors.push(`steps: must have 1-8 steps (got ${Array.isArray(plan.steps) ? plan.steps.length : typeof plan.steps})`);
    return errors;
  }
  plan.steps.forEach((step, k) => {
    const at = `steps[${k}]`;
    if (!isText(step?.title, 60)) errors.push(`${at}.title: must be 1-60 characters`);
    const checks = step?.checks;
    if (!Array.isArray(checks) || checks.length < 1 || checks.length > 4) {
      errors.push(`${at}.checks: must have 1-4 checks (got ${Array.isArray(checks) ? checks.length : typeof checks})`);
    } else {
      checks.forEach((check, i) => {
        if (!isText(check, 70)) errors.push(`${at}.checks[${i}]: must be 1-70 characters`);
      });
    }
  });
  return errors;
}

/**
 * Parse `timeline.jsonl` into events ordered by `t`.
 *
 * `render` calls it on the file the record commands appended to. Lines are
 * written in call order, but browser events are drained later than they
 * happen, so the parse sorts by `t` (stable: ties keep file order).
 *
 * @param text - Contents of `timeline.jsonl`.
 * @returns Events, oldest first.
 * @throws When a non-empty line is not valid JSON; the message names the line.
 */
export function parseTimeline(text) {
  const events = [];
  text.split('\n').forEach((line, k) => {
    // Blank lines carry nothing; the file ends with one.
    if (line.trim() === '') return;
    try {
      events.push(JSON.parse(line));
    } catch (error) {
      throw new Error(`timeline.jsonl line ${k + 1}: ${error.message}`);
    }
  });
  return events.sort((a, b) => a.t - b.t);
}

/** Whether two `[start, end)` ranges share any time. */
function overlaps(range, gap) {
  return range.start < gap.end && range.end > gap.start;
}

/**
 * Why an idle stretch is fast-forwarded. Ordered: the first rule that applies wins.
 * `ctx` holds the prep ranges, `step` times and pending API ranges of the run.
 */
const IDLE_REASON_RULES = [
  { reason: 'preparing', applies: (gap, ctx) => ctx.prepRanges.some((range) => overlaps(range, gap)) },
  { reason: 'next-step', applies: (gap, ctx) => ctx.stepTimes.some((t) => t >= gap.start && t <= gap.end) },
  { reason: 'waiting-response', applies: (gap, ctx) => ctx.apiRanges.some((range) => overlaps(range, gap)) },
  { reason: 'writing-notes', applies: () => true },
];

/** The facts the reason rules read, gathered once per run. */
function idleContext(events, stopMs) {
  const prepRanges = [];
  let prepStart = null;
  const responses = new Map(events.filter((e) => e.type === 'response').map((e) => [e.id, e.t]));
  for (const e of events) {
    // A `prep start` without its `end` runs to the end of the recording.
    if (e.type === 'prep' && e.state === 'start' && prepStart === null) prepStart = e.t;
    if (e.type === 'prep' && e.state === 'end' && prepStart !== null) {
      prepRanges.push({ start: prepStart, end: e.t });
      prepStart = null;
    }
  }
  if (prepStart !== null) prepRanges.push({ start: prepStart, end: stopMs });
  return {
    prepRanges,
    stepTimes: events.filter((e) => e.type === 'step').map((e) => e.t),
    apiRanges: events
      .filter((e) => e.type === 'request' && API_TYPES.has(e.resourceType))
      .map((e) => ({ start: e.t, end: responses.get(e.id) ?? Infinity })),
  };
}

/** The real-time windows: each `[act-start, act-end]`, clamped to the recording. */
function realWindows(events, startMs, stopMs) {
  const windows = [];
  let open = null;
  for (const e of events) {
    if (e.t < startMs || e.t > stopMs) continue;
    if (e.type === 'act-start') {
      // An `act` killed before its `act-end` ends where the next one starts.
      if (open !== null) windows.push({ start: open, end: e.t });
      open = e.t;
    }
    if (e.type === 'act-end' && open !== null) {
      windows.push({ start: open, end: e.t });
      open = null;
    }
  }
  if (open !== null) windows.push({ start: open, end: stopMs });
  return windows;
}

/** The idle segment for one whole gap, or nothing when the gap is empty. */
function idleSegment(start, end, ctx) {
  const lengthSec = (end - start) / 1000;
  if (lengthSec <= 0) return [];
  // Under a second plays as is, with no badge.
  if (lengthSec < FAST_FORWARD_FROM_SEC) return [{ kind: 'idle', srcStartMs: start, srcEndMs: end, playedSec: lengthSec }];
  const gap = { start, end };
  const { reason } = IDLE_REASON_RULES.find((rule) => rule.applies(gap, ctx));
  const playedSec = Math.min(4.0, Math.max(0.8, lengthSec / 8));
  return [{ kind: 'idle', srcStartMs: start, srcEndMs: end, playedSec, reason }];
}

/** The `video-start` and `video-stop` bounds of the recording, in epoch ms. */
function recordingBounds(events) {
  const start = events.find((e) => e.type === 'video-start');
  const stop = events.find((e) => e.type === 'video-stop');
  if (!start || !stop) throw new Error('timeline.jsonl has no video-start or video-stop: run record and stop first');
  return { startMs: start.epochMs, stopMs: stop.t };
}

/**
 * Cut the recording into real-time and idle segments.
 *
 * `render` calls it once per run; every other function maps time through its
 * result. Real time is each `act`; every other stretch is one whole idle gap,
 * never split, fast-forwarded when it lasts 1 s or more.
 *
 * @param events - Output of {@link parseTimeline}.
 * @returns Segments in source order, covering `video-start.epochMs` to `video-stop.t`.
 * @throws When the timeline has no `video-start` or `video-stop`.
 */
export function buildSegments(events) {
  const { startMs, stopMs } = recordingBounds(events);
  const ctx = idleContext(events, stopMs);
  const segments = [];
  let cursor = startMs;
  for (const w of realWindows(events, startMs, stopMs)) {
    segments.push(...idleSegment(cursor, w.start, ctx));
    // A zero-length act adds nothing to play.
    if (w.end > w.start) segments.push({ kind: 'real', srcStartMs: w.start, srcEndMs: w.end, playedSec: (w.end - w.start) / 1000 });
    cursor = w.end;
  }
  segments.push(...idleSegment(cursor, stopMs, ctx));
  return segments;
}

/**
 * Map a moment of the recording to its time in the output mp4.
 *
 * `buildSummary` uses it for every `*Sec` field. The output starts with the
 * title and step list cards, so the recording's first frame is at 8.0 s.
 * Times outside the recording clamp to its first or last frame.
 *
 * @param segments - Output of {@link buildSegments}.
 * @param epochMs - A moment on the recording's clock (an event's `t`).
 * @returns Seconds into the output video.
 */
export function toOutputSec(segments, epochMs) {
  let out = INTRO_SEC;
  for (const s of segments) {
    if (epochMs < s.srcStartMs) return out;
    if (epochMs <= s.srcEndMs) return out + ((epochMs - s.srcStartMs) / (s.srcEndMs - s.srcStartMs)) * s.playedSec;
    out += s.playedSec;
  }
  return out;
}

/**
 * Give each segment a whole number of output frames.
 *
 * Boundaries round the running total, so rounding never drifts. `render`
 * uses the frame counts to retime `raw.webm`, and the HUD states use the same
 * boundaries, so the HUD and the video change on the same frame.
 *
 * @param segments - Output of {@link buildSegments}.
 * @returns Each segment with `startFrame` and `endFrame` (exclusive), counted from the recording's first output frame.
 */
export function frameSegments(segments) {
  let total = 0;
  return segments.map((s) => {
    const startFrame = Math.round(total * FPS);
    total += s.playedSec;
    return { ...s, startFrame, endFrame: Math.round(total * FPS) };
  });
}

/** Output length in frames: both intro cards, the recording, the summary card. */
function totalFrames(framed) {
  return (INTRO_SEC + SUMMARY_SEC) * FPS + (framed.at(-1)?.endFrame ?? 0);
}

/** `mm:ss` of a time in seconds, floored to the second. */
function clockText(sec) {
  const whole = Math.floor(sec + 1e-9);
  return `${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

/** `mm:ss.s` of a time in seconds, rounded to 0.1 s. */
function videoTimeText(sec) {
  const tenths = Math.round(sec * 10);
  const minutes = Math.floor(tenths / 600);
  return `${String(minutes).padStart(2, '0')}:${((tenths - minutes * 600) / 10).toFixed(1).padStart(4, '0')}`;
}

/** `YYYY/MM/DD HH:mm:ss` in the machine's local time zone. */
function localDateTime(epochMs) {
  const d = new Date(epochMs);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** The step on screen when each event happened: `step` events open a visit. */
function stepVisits(events) {
  let visit = 0;
  let n = null;
  return events.map((e) => {
    if (e.type === 'step') {
      visit += 1;
      n = e.n;
    }
    return { visit, n };
  });
}

/** API requests of the recording with their response, step and timing. */
function apiRequests(events) {
  const { startMs, stopMs } = recordingBounds(events);
  const visits = stepVisits(events);
  const responses = new Map(events.filter((e) => e.type === 'response').map((e) => [e.id, e]));
  return events
    .map((e, k) => ({ e, step: visits[k].n }))
    .filter(({ e }) => e.type === 'request' && API_TYPES.has(e.resourceType) && e.t >= startMs && e.t <= stopMs)
    .map(({ e, step }) => {
      const response = responses.get(e.id);
      // A response after `video-stop` was not seen by the recording.
      const done = response && response.t <= stopMs ? response : null;
      return { request: e, response: done, step };
    });
}

/** Per plan step: result, note, first `step` event time and API count. */
function stepFacts(plan, events, segments) {
  const requests = apiRequests(events);
  return plan.steps.map((step, k) => {
    const n = k + 1;
    const started = events.find((e) => e.type === 'step' && e.n === n);
    const result = events.findLast((e) => e.type === 'result' && e.n === n);
    return {
      n,
      title: step.title,
      result: result?.result ?? 'skipped',
      note: result?.note ?? null,
      startSec: started ? round3(toOutputSec(segments, started.t)) : null,
      apiCount: requests.filter((r) => r.step === n).length,
    };
  });
}

/** Check status after a `check` event's state. */
const CHECK_STATUS = { start: 'current', pass: 'pass', fail: 'fail' };

/** The HUD model before the first `step` event. */
const EMPTY_MODEL = { visit: 0, n: null, doing: null, checks: {}, opIndex: -1, requests: [], console: [] };

/**
 * How each event type changes the HUD model. Types not listed leave it as is.
 * A `step` event starts a fresh model: requests and console lines belong to
 * the step in which they started.
 */
const REDUCERS = {
  step: (m, e) => ({ ...EMPTY_MODEL, visit: m.visit + 1, n: e.n }),
  doing: (m, e) => ({ ...m, doing: e.text }),
  check: (m, e) => ({ ...m, checks: { ...m.checks, [e.i]: CHECK_STATUS[e.state] } }),
  'act-start': (m) => (m.n === null ? m : { ...m, opIndex: m.opIndex + 1 }),
  request: (m, e) =>
    m.n === null || !API_TYPES.has(e.resourceType)
      ? m
      : { ...m, requests: [...m.requests, { id: e.id, method: e.method, url: e.url, startT: e.t, endT: null, status: null, failed: false }] },
  response: (m, e) =>
    m.requests.some((r) => r.id === e.id)
      ? { ...m, requests: m.requests.map((r) => (r.id === e.id ? { ...r, endT: e.t, status: e.status, failed: e.failed } : r)) }
      : m,
  console: (m, e) => (m.n === null ? m : { ...m, console: [...m.console, { level: e.level, text: e.text }] }),
};

/** Apply one event to the HUD model. */
function reduce(model, event) {
  const reducer = REDUCERS[event.type];
  return reducer ? reducer(model, event) : model;
}

/**
 * The 操作 lines on screen: the current one plus up to 2 before and 2 after.
 * Before a step's first `act` (current -1) every line is future and the
 * window sits at the first line.
 */
function operationWindow(texts, current) {
  const center = Math.max(current, 0);
  const from = Math.max(0, center - 2);
  return texts.slice(from, center + 3).map((text, k) => {
    const index = from + k;
    const status = current < 0 || index > current ? 'future' : index === current ? 'current' : 'past';
    return { text, status };
  });
}

/** One API row as drawn: status, method, cut pathname, real duration, query lines. */
function apiRow(request, labels) {
  const { params, moreParams } = queryLines(request.url);
  const pending = request.endT === null;
  let status = String(request.status ?? '-');
  if (pending) status = '…';
  else if (request.failed) status = 'ERR';
  return {
    status,
    method: request.method,
    path: cut(urlPath(request.url), MAX_PATH_CHARS),
    duration: pending ? labels.pending : `${Math.round(request.endT - request.startT)}ms`,
    params,
    moreParams,
  };
}

/** Pixel height of one row block in the API panel. */
function rowHeight(row) {
  return API_LAYOUT.row + API_LAYOUT.param * row.params.length + (row.moreParams > 0 ? API_LAYOUT.more : 0) + API_LAYOUT.gap;
}

/** Keep the newest rows that fit the API block; the oldest drop first. */
function fitApiRows(rows) {
  let shown = rows.length;
  while (shown > 0) {
    const hidden = rows.length - shown;
    const height = API_LAYOUT.header + (hidden > 0 ? API_LAYOUT.earlier : 0) + rows.slice(hidden).reduce((sum, row) => sum + rowHeight(row), 0);
    if (height <= API_LAYOUT.block) break;
    shown -= 1;
  }
  return { hiddenBefore: rows.length - shown, rows: rows.slice(rows.length - shown) };
}

/** Fields every still has, so each entry of `hud-states.json` has one shape. */
const BLANK_STATE = {
  clock: null,
  badge: null,
  step: null,
  checks: [],
  doing: null,
  operations: [],
  api: { hiddenBefore: 0, rows: [] },
  console: [],
  summary: null,
};

/** Pick label strings by key. */
function pick(labels, keys) {
  return Object.fromEntries(keys.map((key) => [key, labels[key]]));
}

/** Project the HUD model at one moment into the display fields of a step still. */
function projectStep(model, plan, opsByVisit, labels) {
  if (model.n === null) return {};
  const planStep = plan.steps[model.n - 1];
  return {
    step: { n: model.n, total: plan.steps.length, title: planStep?.title ?? '' },
    checks: (planStep?.checks ?? []).map((text, k) => ({ text, status: model.checks[k + 1] ?? 'idle' })),
    doing: model.doing,
    operations: operationWindow(opsByVisit[model.visit] ?? [], model.opIndex),
    api: fitApiRows(model.requests.map((r) => apiRow(r, labels))),
    console: model.console.slice(-MAX_CONSOLE_LINES).map((c) => ({ level: c.level, text: cut(c.text, MAX_CONSOLE_CHARS) })),
  };
}

/** The 操作 texts of each step visit, in order, known ahead so future lines can show. */
function operationsByVisit(events) {
  const visits = stepVisits(events);
  const ops = {};
  events.forEach((e, k) => {
    if (e.type === 'act-start' && visits[k].n !== null) (ops[visits[k].visit] ??= []).push(e.text);
  });
  return ops;
}

/** The step stills of the retimed recording: one per change of HUD state or clock second. */
function recordingStates({ plan, events, framed, labels }) {
  const opsByVisit = operationsByVisit(events);
  const stepLabels = pick(labels, ['checks', 'doing', 'operations', 'api', 'console', 'none', 'noCalls', 'earlier', 'more']);
  const frames = framed.at(-1)?.endFrame ?? 0;
  const states = [];
  let model = EMPTY_MODEL;
  let next = 0;
  let seg = 0;
  let lastKey = null;
  for (let f = 0; f < frames; f += 1) {
    while (framed[seg].endFrame <= f) seg += 1;
    const s = framed[seg];
    const srcMs = s.srcStartMs + ((f - s.startFrame) / (s.endFrame - s.startFrame)) * (s.srcEndMs - s.srcStartMs);
    // Fold every event that happened by this frame's source moment.
    while (next < events.length && events[next].t <= srcMs) model = reduce(model, events[next++]);
    const outSec = INTRO_SEC + f / FPS;
    const badge = s.reason
      ? fill(labels.badge, { reason: labels.reasons[s.reason], sec: ((s.srcEndMs - s.srcStartMs) / 1000).toFixed(1) })
      : null;
    const state = { kind: 'step', ...BLANK_STATE, clock: clockText(outSec), badge, ...projectStep(model, plan, opsByVisit, labels), labels: stepLabels };
    const key = JSON.stringify(state);
    // Same HUD and same clock second: the current still stays on screen.
    if (key === lastKey) continue;
    states.push({ fromSec: round3(outSec), toSec: null, ...state });
    lastKey = key;
  }
  return states;
}

/**
 * Build one HUD state per still, in output order.
 *
 * `render` draws each entry with `hudHtml` and writes the array to
 * `hud-states.json`. A reducer folds the events up to each output frame
 * (30 fps); a new still starts when the HUD state or the clock's second
 * changes. Cards bracket the recording: title, step list, then summary.
 *
 * @param input.plan - Parsed `plan.json`.
 * @param input.events - Output of {@link parseTimeline}.
 * @param input.segments - Output of {@link buildSegments}.
 * @param input.lang - `ja` or `en`: which labels to draw.
 * @returns States with `fromSec` / `toSec` in output seconds; each lasts until the next.
 */
export function buildHudStates({ plan, events, segments, lang }) {
  const labels = LABELS[lang];
  const framed = frameSegments(segments);
  const { startMs } = recordingBounds(events);
  const title = {
    fromSec: 0,
    toSec: TITLE_SEC,
    kind: 'title',
    ...BLANK_STATE,
    card: {
      title: plan.title,
      goal: plan.goal,
      environment: plan.environment,
      recordedAt: localDateTime(startMs),
      stepCount: fill(labels.stepCount, { n: plan.steps.length }),
    },
    labels: pick(labels, ['verify', 'environment', 'recordedAt', 'steps']),
  };
  const stepList = {
    fromSec: TITLE_SEC,
    toSec: INTRO_SEC,
    kind: 'steps',
    ...BLANK_STATE,
    card: { steps: plan.steps.map((s, k) => ({ n: k + 1, title: s.title })) },
    labels: pick(labels, ['steps']),
  };
  const recording = recordingStates({ plan, events, framed, labels });
  const summaryFrom = round3(INTRO_SEC + (framed.at(-1)?.endFrame ?? 0) / FPS);
  const summary = {
    fromSec: summaryFrom,
    toSec: round3(totalFrames(framed) / FPS),
    kind: 'summary',
    ...BLANK_STATE,
    summary: stepFacts(plan, events, segments).map((s) => ({
      n: s.n,
      title: s.title,
      result: labels.results[s.result] ?? labels.results.skipped,
      note: s.note,
      videoTime: s.startSec === null ? '-' : videoTimeText(s.startSec),
      api: fill(labels.apiCount, { n: s.apiCount }),
    })),
    labels: pick(labels, ['summary', 'number', 'steps', 'result', 'videoTime', 'apiColumn', 'results']),
  };
  // Each recording still lasts until the next one starts.
  recording.forEach((state, k) => {
    state.toSec = recording[k + 1]?.fromSec ?? summaryFrom;
  });
  return [title, stepList, ...recording, summary];
}

/**
 * Count the writes each host received, whatever sent them: `fetch`, a form
 * post or `navigator.sendBeacon`, which the API panel does not show.
 *
 * `render` calls it, drops the hosts that are this machine, and hands the
 * rest to {@link buildSummary}.
 *
 * @param events - Output of {@link parseTimeline}.
 * @returns One `{ host, method, count }` per host and method, in first-seen order.
 */
export function countWrites(events) {
  const writes = new Map();
  for (const e of events) {
    if (e.type !== 'request' || !WRITE_METHODS.has(e.method)) continue;
    const host = new URL(e.url).hostname;
    const key = `${e.method} ${host}`;
    writes.set(key, { host, method: e.method, count: (writes.get(key)?.count ?? 0) + 1 });
  }
  return [...writes.values()];
}

/**
 * Build `summary.json` for a rendered run.
 *
 * `render` writes it beside the mp4; `verify` and the skill's report read it.
 * Step results and notes come from `result` events; a step with none is
 * `skipped`. Request durations are real time; `*Sec` fields are output time.
 *
 * @param input.plan - Parsed `plan.json`.
 * @param input.events - Output of {@link parseTimeline}.
 * @param input.segments - Output of {@link buildSegments}.
 * @param input.mp4 - Absolute path of the rendered video.
 * @param input.outsideWrites - The entries of {@link countWrites} whose host is not this machine.
 * @returns The summary object, schema as in `references/hud-layout.md`.
 */
export function buildSummary({ plan, events, segments, mp4, outsideWrites }) {
  const { startMs, stopMs } = recordingBounds(events);
  return {
    mp4,
    durationSec: round3(totalFrames(frameSegments(segments)) / FPS),
    recordedSec: round3((stopMs - startMs) / 1000),
    consoleCount: events.filter((e) => e.type === 'console' && e.t >= startMs && e.t <= stopMs).length,
    steps: stepFacts(plan, events, segments),
    requests: apiRequests(events).map(({ request, response, step }) => ({
      step,
      method: request.method,
      path: urlPath(request.url),
      status: response && !response.failed ? response.status : null,
      durationMs: response ? Math.round(response.t - request.t) : null,
      startedAtSec: round3(toOutputSec(segments, request.t)),
      finishedAtSec: response ? round3(toOutputSec(segments, response.t)) : null,
    })),
    outsideWrites,
    fastForward: segments
      .filter((s) => s.reason)
      .map((s) => ({
        reason: s.reason,
        realSec: round3((s.srcEndMs - s.srcStartMs) / 1000),
        playedSec: round3(s.playedSec),
        atSec: round3(toOutputSec(segments, s.srcStartMs)),
      })),
  };
}
