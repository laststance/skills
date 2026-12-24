import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { hudHtml } from '../scripts/hud.mjs';
import { buildHudStates, buildSegments, buildSummary, toOutputSec, validatePlan } from '../scripts/timeline.mjs';

const PLAN = {
  name: 'demo',
  lang: 'ja',
  title: 'Demo run',
  goal: 'The data loads',
  environment: ['http://127.0.0.1:3000'],
  steps: [
    { title: 'Load data', checks: ['The JSON shows'] },
    { title: 'Break', checks: ['An error banner appears'] },
  ],
};

/** Assert two floats agree to 1e-9. */
function assertClose(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${expected}, got ${actual}`);
}

/** A run whose only idle stretch is the first `ms` milliseconds, followed by one 1 s act. */
function leadingIdle(ms) {
  return [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: ms, type: 'act-start', text: 'Click Load' },
    { t: ms + 1000, type: 'act-end', exitCode: 0 },
    { t: ms + 1000, type: 'video-stop' },
  ];
}

// --- idle length and badge ---

// protects=idle under 1 s plays at real speed with no badge; fails_when=0.9 s is retimed or shows a fast-forward badge; no_claim=segment math only, not ffmpeg's retiming
test('an idle stretch of 0.9 s plays in 0.9 s with no fast-forward badge', () => {
  // Arrange
  const events = leadingIdle(900);

  // Act
  const segments = buildSegments(events);
  const states = buildHudStates({ plan: PLAN, events, segments, lang: 'ja' });

  // Assert
  assert.equal(segments[0].playedSec, 0.9);
  assert.equal(segments[0].reason, undefined);
  assert.deepEqual([...new Set(states.map((s) => s.badge))], [null]);
});

// protects=a 1.3 s idle stretch is floored to 0.8 s and badged; fails_when=it plays longer than 0.8 s or loses its badge; no_claim=segment math only
test('an idle stretch of 1.3 s plays in 0.8 s under a fast-forward badge', () => {
  // Arrange
  const events = leadingIdle(1300);

  // Act
  const segments = buildSegments(events);
  const states = buildHudStates({ plan: PLAN, events, segments, lang: 'ja' });

  // Assert
  assert.equal(segments[0].playedSec, 0.8);
  assert.equal(states[2].badge, '早送り: 観察を書いている 1.3 秒');
});

// protects=idle plays at 1/8 speed between the bounds; fails_when=8.9 s plays in anything but 1.1125 s; no_claim=segment math only
test('an idle stretch of 8.9 s plays in 1.1125 s', () => {
  // Arrange
  const events = leadingIdle(8900);

  // Act
  const segments = buildSegments(events);

  // Assert
  assert.equal(segments[0].playedSec, 1.1125);
  assert.equal(segments[0].reason, 'writing-notes');
});

// protects=long idle still plays at 1/8 speed below the 4 s cap; fails_when=30.9 s plays in anything but 3.8625 s; no_claim=segment math only
test('an idle stretch of 30.9 s plays in 3.8625 s', () => {
  // Arrange
  const events = leadingIdle(30900);

  // Act
  const segments = buildSegments(events);

  // Assert
  assert.equal(segments[0].playedSec, 3.8625);
});

// protects=no idle stretch plays longer than 4 s; fails_when=60 s plays in more than 4.0 s; no_claim=segment math only
test('an idle stretch of 60 s is capped at 4.0 s', () => {
  // Arrange
  const events = leadingIdle(60000);

  // Act
  const segments = buildSegments(events);

  // Assert
  assert.equal(segments[0].playedSec, 4.0);
});

// --- reason order ---

// protects=準備中 wins over every other reason when any part of the stretch is inside prep; fails_when=a stretch touching prep shows another reason; no_claim=canned events stand in for recorded ones
test('a fast-forward that touches a prep range is badged 準備中 even with a step and a pending fetch inside', () => {
  // Arrange
  const events = [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 4000, type: 'step', n: 1 },
    { t: 5000, type: 'request', id: 1, method: 'GET', url: 'http://x/a', resourceType: 'fetch' },
    { t: 9000, type: 'prep', state: 'start' },
    { t: 10000, type: 'act-start', text: 'Seed data' },
    { t: 10500, type: 'prep', state: 'end' },
    { t: 11000, type: 'act-end', exitCode: 0 },
    { t: 11000, type: 'video-stop' },
  ];

  // Act
  const segments = buildSegments(events);
  const states = buildHudStates({ plan: PLAN, events, segments, lang: 'ja' });

  // Assert
  assert.equal(segments[0].reason, 'preparing');
  assert.equal(states[2].badge, '早送り: 準備中 10.0 秒');
});

// protects=次のステップへ wins over a pending fetch; fails_when=a stretch holding a step event is badged 応答待ち or 観察を書いている; no_claim=canned events stand in for recorded ones
test('a fast-forward that holds a step event is badged 次のステップへ even with a pending fetch', () => {
  // Arrange
  const events = [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 4000, type: 'step', n: 1 },
    { t: 5000, type: 'request', id: 1, method: 'GET', url: 'http://x/a', resourceType: 'xhr' },
    { t: 10000, type: 'act-start', text: 'Click Load' },
    { t: 11000, type: 'act-end', exitCode: 0 },
    { t: 11000, type: 'video-stop' },
  ];

  // Act
  const segments = buildSegments(events);

  // Assert
  assert.equal(segments[0].reason, 'next-step');
});

// protects=応答待ち shows while a fetch is pending and nothing earlier in the table applies; fails_when=a stretch with a pending fetch is badged 観察を書いている; no_claim=canned events stand in for recorded ones
test('a fast-forward with a fetch pending during it is badged 応答待ち', () => {
  // Arrange
  const events = [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 100, type: 'step', n: 1 },
    { t: 500, type: 'act-start', text: 'Click Load' },
    { t: 900, type: 'request', id: 1, method: 'GET', url: 'http://x/slow', resourceType: 'fetch' },
    { t: 1500, type: 'act-end', exitCode: 0 },
    { t: 7000, type: 'response', id: 1, status: 200, failed: false },
    { t: 11500, type: 'act-start', text: 'Click Next' },
    { t: 12500, type: 'act-end', exitCode: 0 },
    { t: 12500, type: 'video-stop' },
  ];

  // Act
  const segments = buildSegments(events);

  // Assert
  assert.deepEqual(
    segments.map((s) => [s.kind, s.reason]),
    [['idle', undefined], ['real', undefined], ['idle', 'waiting-response'], ['real', undefined]],
  );
});

// protects=観察を書いている is the fallback reason; fails_when=a plain stretch gets another reason or none; no_claim=canned events stand in for recorded ones
test('a fast-forward with no prep, step or pending fetch is badged 観察を書いている', () => {
  // Arrange
  const events = [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 100, type: 'step', n: 1 },
    { t: 500, type: 'act-start', text: 'Click Load' },
    { t: 1500, type: 'act-end', exitCode: 0 },
    { t: 3000, type: 'check', i: 1, state: 'pass' },
    { t: 6500, type: 'act-start', text: 'Click Next' },
    { t: 7500, type: 'act-end', exitCode: 0 },
    { t: 7500, type: 'video-stop' },
  ];

  // Act
  const segments = buildSegments(events);
  const states = buildHudStates({ plan: PLAN, events, segments, lang: 'en' });

  // Assert
  assert.equal(segments[2].reason, 'writing-notes');
  assert.ok(states.some((s) => s.badge === 'Fast-forward: writing notes 5.0 s'));
});

// --- epoch to output time ---

const MAPPED = [
  { t: 0, type: 'video-start', epochMs: 0 },
  { t: 2000, type: 'act-start', text: 'Click Load' },
  { t: 4000, type: 'act-end', exitCode: 0 },
  { t: 20000, type: 'video-stop' },
];

// protects=a moment inside an act lands at real speed after both 4 s cards; fails_when=the 8 s intro or the leading fast-forward is not counted; no_claim=none beyond protects
test('a moment inside an act maps to 8 s of cards plus the played time before it', () => {
  // Arrange
  const segments = buildSegments(MAPPED);

  // Act
  const out = toOutputSec(segments, 3000);

  // Assert
  assertClose(out, 9.8);
});

// protects=a moment inside a fast-forward lands proportionally inside its shortened span; fails_when=the fast-forward is mapped at real speed; no_claim=none beyond protects
test('a moment halfway through a fast-forward maps halfway through its played span', () => {
  // Arrange
  const segments = buildSegments(MAPPED);

  // Act
  const out = toOutputSec(segments, 12000);

  // Assert
  assertClose(out, 11.8);
});

// protects=moments outside the recording clamp to its first and last frame; fails_when=they map before 8 s or past the end; no_claim=none beyond protects
test('moments before video-start or after video-stop clamp to the recording edges', () => {
  // Arrange
  const segments = buildSegments(MAPPED);

  // Act
  const before = toOutputSec(segments, -500);
  const after = toOutputSec(segments, 25000);

  // Assert
  assertClose(before, 8.0);
  assertClose(after, 12.8);
});

// --- plan limits ---

// protects=a plan inside every limit opens; fails_when=a valid plan reports a violation; no_claim=none beyond protects
test('a plan inside every limit has no violations', () => {
  // Arrange
  const plan = PLAN;

  // Act
  const errors = validatePlan(plan);

  // Assert
  assert.deepEqual(errors, []);
});

// protects=open prints one line per violation; fails_when=a bad name and 0 steps give anything but exactly 2 lines; no_claim=line wording is checked here; exit code 2 is checked in e2e
test('a plan with a spaced name and 0 steps reports exactly those 2 violations', () => {
  // Arrange
  const plan = { ...PLAN, name: 'demo app', steps: [] };

  // Act
  const errors = validatePlan(plan);

  // Assert
  assert.deepEqual(errors, ['name: must match ^[a-z0-9][a-z0-9-]{0,63}$ (got "demo app")', 'steps: must have 1-8 steps (got 0)']);
});

// protects=the title fits the title card; fails_when=an 81-character title passes; no_claim=none beyond protects
test('a plan title of 81 characters is rejected', () => {
  // Arrange
  const plan = { ...PLAN, title: 'x'.repeat(81) };

  // Act
  const errors = validatePlan(plan);

  // Assert
  assert.deepEqual(errors, ['title: must be 1-80 characters']);
});

// protects=a step's checks fit the 確認事項 list; fails_when=a step with 5 checks passes; no_claim=none beyond protects
test('a step with 5 checks is rejected', () => {
  // Arrange
  const plan = { ...PLAN, steps: [{ title: 'Load data', checks: ['a', 'b', 'c', 'd', 'e'] }] };

  // Act
  const errors = validatePlan(plan);

  // Assert
  assert.deepEqual(errors, ['steps[0].checks: must have 1-4 checks (got 5)']);
});

// --- 操作 window of 5 ---

/** Step 1 with 7 acts: Op 1 at 1 s, Op 2 at 3 s, ... Op 7 at 13 s, each 1.5 s long. */
const SEVEN_OPS = [
  { t: 0, type: 'video-start', epochMs: 0 },
  { t: 100, type: 'step', n: 1 },
  ...[0, 1, 2, 3, 4, 5, 6].flatMap((k) => [
    { t: 1000 + k * 2000, type: 'act-start', text: `Op ${k + 1}` },
    { t: 2500 + k * 2000, type: 'act-end', exitCode: 0 },
  ]),
  { t: 15000, type: 'video-stop' },
];

/** The operations list of the first step still where `text` is current, or all future when `text` is null. */
function operationsWhen(text) {
  const segments = buildSegments(SEVEN_OPS);
  const states = buildHudStates({ plan: PLAN, events: SEVEN_OPS, segments, lang: 'ja' });
  return states.find((s) => s.step && (text === null ? true : s.operations.some((o) => o.text === text && o.status === 'current'))).operations;
}

// protects=before a step's first act the 操作 list shows upcoming lines, all muted; fails_when=a line shows as current or past before any act; no_claim=canned events stand in for recorded ones
test('before the first act every 操作 line is future', () => {
  // Arrange
  const text = null;

  // Act
  const operations = operationsWhen(text);

  // Assert
  assert.deepEqual(operations, [
    { text: 'Op 1', status: 'future' },
    { text: 'Op 2', status: 'future' },
    { text: 'Op 3', status: 'future' },
  ]);
});

// protects=the 操作 list centers the current line with 2 before and 2 after; fails_when=the window shifts, grows past 5 or mislabels past/future; no_claim=canned events stand in for recorded ones
test('a current 操作 in the middle shows 2 past lines before it and 2 future lines after it', () => {
  // Arrange
  const text = 'Op 4';

  // Act
  const operations = operationsWhen(text);

  // Assert
  assert.deepEqual(operations, [
    { text: 'Op 2', status: 'past' },
    { text: 'Op 3', status: 'past' },
    { text: 'Op 4', status: 'current' },
    { text: 'Op 5', status: 'future' },
    { text: 'Op 6', status: 'future' },
  ]);
});

// protects=the last 操作 shows only what came before it; fails_when=lines from outside the step appear or the window pads; no_claim=canned events stand in for recorded ones
test('the last 操作 of a step shows its 2 past lines and nothing after', () => {
  // Arrange
  const text = 'Op 7';

  // Act
  const operations = operationsWhen(text);

  // Assert
  assert.deepEqual(operations, [
    { text: 'Op 5', status: 'past' },
    { text: 'Op 6', status: 'past' },
    { text: 'Op 7', status: 'current' },
  ]);
});

// --- 前に N 件 overflow ---

/** Step 1 with `count` finished fetches to /api/1.. /api/count, each with `query` appended. */
function manyRequests(count, query) {
  const requests = Array.from({ length: count }, (_, k) => [
    { t: 1000 + k * 100, type: 'request', id: k + 1, method: 'GET', url: `http://x/api/${k + 1}${query}`, resourceType: 'fetch' },
    { t: 1050 + k * 100, type: 'response', id: k + 1, status: 200, failed: false },
  ]).flat();
  return [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 100, type: 'step', n: 1 },
    { t: 500, type: 'act-start', text: 'Load all' },
    ...requests,
    { t: 3500, type: 'act-end', exitCode: 0 },
    { t: 3500, type: 'video-stop' },
  ];
}

// protects=5 rows of 2 params fit the 500 px API block with no 前に line; fails_when=a row is hidden while all fit; no_claim=pixel fit on screen is checked by the render tests, not here
test('5 API rows with 2 params each all fit, with no 前に N 件 line', () => {
  // Arrange
  const events = manyRequests(5, '?a=1&b=2');
  const segments = buildSegments(events);

  // Act
  const last = buildHudStates({ plan: PLAN, events, segments, lang: 'ja' }).findLast((s) => s.kind === 'step');

  // Assert
  assert.equal(last.api.hiddenBefore, 0);
  assert.deepEqual(last.api.rows.map((r) => r.path), ['/api/1', '/api/2', '/api/3', '/api/4', '/api/5']);
  assert.ok(!hudHtml(last).includes('前に'));
});

// protects=when rows overflow, the oldest drop first, the 前に N 件 line takes its 24 px, and it counts the hidden rows; fails_when=the newest row is dropped, the 前に line's height is ignored, or the count is wrong or not drawn; no_claim=pixel fit on screen is checked by the render tests, not here
test('13 bare API rows overflow: the 2 oldest drop and 前に 2 件 is drawn', () => {
  // Arrange
  const events = manyRequests(13, '');
  const segments = buildSegments(events);

  // Act
  const last = buildHudStates({ plan: PLAN, events, segments, lang: 'ja' }).findLast((s) => s.kind === 'step');

  // Assert
  assert.equal(last.api.hiddenBefore, 2);
  assert.deepEqual(last.api.rows.map((r) => r.path), ['/api/3', '/api/4', '/api/5', '/api/6', '/api/7', '/api/8', '/api/9', '/api/10', '/api/11', '/api/12', '/api/13']);
  assert.ok(hudHtml(last).includes('前に 2 件'));
});

// --- edge rules ---

// protects=a request with no response by video-stop stays 通信中 and has null timing in summary.json; fails_when=it shows a duration or a status; no_claim=canned events stand in for recorded ones
test('a request still pending at video-stop shows 通信中 and has null status, duration and finish time', () => {
  // Arrange
  const events = [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 100, type: 'step', n: 1 },
    { t: 500, type: 'act-start', text: 'Click Load' },
    { t: 700, type: 'request', id: 1, method: 'POST', url: 'http://x/api/orders', resourceType: 'fetch' },
    { t: 1500, type: 'act-end', exitCode: 0 },
    { t: 1500, type: 'video-stop' },
  ];
  const segments = buildSegments(events);

  // Act
  const last = buildHudStates({ plan: PLAN, events, segments, lang: 'ja' }).findLast((s) => s.kind === 'step');
  const summary = buildSummary({ plan: PLAN, events, segments, mp4: '/out/demo.mp4' });

  // Assert
  assert.deepEqual(last.api.rows[0], { status: '…', method: 'POST', path: '/api/orders', duration: '通信中', params: [], moreParams: 0 });
  assert.deepEqual(summary.requests, [{ step: 1, method: 'POST', path: '/api/orders', status: null, durationMs: null, startedAtSec: 8.7, finishedAtSec: null }]);
});

// protects=a step with no API call says so, in the render language, instead of leaving the API block blank; fails_when=either label is missing from the still or its labels, or it stays after a call; no_claim=canned events stand in for recorded ones
test('a step with no API call shows (まだ通信なし) in ja and (no calls yet) in en until the first call', () => {
  // Arrange
  const events = [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 100, type: 'step', n: 1 },
    { t: 500, type: 'act-start', text: 'Click Load' },
    { t: 1000, type: 'request', id: 1, method: 'GET', url: 'http://x/a', resourceType: 'fetch' },
    { t: 1500, type: 'act-end', exitCode: 0 },
    { t: 1500, type: 'video-stop' },
  ];
  const segments = buildSegments(events);

  // Act
  const [ja, en] = ['ja', 'en'].map((lang) => buildHudStates({ plan: PLAN, events, segments, lang }).filter((s) => s.step));

  // Assert
  assert.deepEqual([ja[0].api.rows, ja[0].labels.noCalls, en[0].labels.noCalls], [[], '(まだ通信なし)', '(no calls yet)']);
  assert.ok(hudHtml(ja[0]).includes('>(まだ通信なし)<'));
  assert.ok(hudHtml(en[0]).includes('>(no calls yet)<'));
  assert.ok(!hudHtml(ja.at(-1)).includes('(まだ通信なし)'), 'the line goes away with the first call');
});

// protects=a failed request reads ERR with its time until failure; fails_when=it shows a status code or 通信中; no_claim=canned events stand in for recorded ones
test('a failed request shows ERR and its milliseconds until failure', () => {
  // Arrange
  const events = [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 100, type: 'step', n: 1 },
    { t: 500, type: 'act-start', text: 'Click Load' },
    { t: 700, type: 'request', id: 1, method: 'GET', url: 'http://x/api/down', resourceType: 'xhr' },
    { t: 1020, type: 'response', id: 1, status: null, failed: true },
    { t: 1500, type: 'act-end', exitCode: 0 },
    { t: 1500, type: 'video-stop' },
  ];
  const segments = buildSegments(events);

  // Act
  const last = buildHudStates({ plan: PLAN, events, segments, lang: 'ja' }).findLast((s) => s.kind === 'step');

  // Assert
  assert.equal(last.api.rows[0].status, 'ERR');
  assert.equal(last.api.rows[0].duration, '320ms');
  assert.ok(hudHtml(last).includes('class="status fail">ERR'));
});

// protects=a step that never started reads 未実行 with - as its video time; fails_when=it gets a time or another result; no_claim=canned events stand in for recorded ones
test('a step with no step event is 未実行 with - under 動画の時刻 and a null startSec', () => {
  // Arrange
  const events = [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 100, type: 'step', n: 1 },
    { t: 500, type: 'act-start', text: 'Click Load' },
    { t: 1500, type: 'act-end', exitCode: 0 },
    { t: 1600, type: 'result', n: 1, result: 'ok' },
    { t: 1700, type: 'video-stop' },
  ];
  const segments = buildSegments(events);

  // Act
  const summaryState = buildHudStates({ plan: PLAN, events, segments, lang: 'ja' }).at(-1);
  const summary = buildSummary({ plan: PLAN, events, segments, mp4: '/out/demo.mp4' });

  // Assert
  assert.deepEqual(
    summaryState.summary.map((r) => [r.result, r.videoTime, r.api]),
    [['問題なし', '00:08.1', '0 件'], ['未実行', '-', '0 件']],
  );
  assert.equal(summary.steps[1].startSec, null);
  assert.equal(summary.steps[1].result, 'skipped');
});

// --- test cards ---

// protects=every test states what it protects, what it rejects and what it does not prove; fails_when=a test( call has no card comment right above it; no_claim=checks the card is present and well-formed, not that it is true
test('every test in the suite carries a protects / fails_when / no_claim card', () => {
  // Arrange
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs'));
  const card = /^\s*\/\/ protects=.+; fails_when=.+; no_claim=.+$/;

  // Act
  const missing = files.flatMap((file) => {
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').split('\n');
    return lines.flatMap((line, k) => (/^\s*test\(/.test(line) && !card.test(lines[k - 1] ?? '') ? [`${file}:${k + 1}`] : []));
  });

  // Assert
  assert.deepEqual(missing, []);
});
