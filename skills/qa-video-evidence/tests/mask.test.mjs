import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hudHtml } from '../scripts/hud.mjs';
import { maskUrl } from '../scripts/mask.mjs';
import { buildHudStates, buildSegments } from '../scripts/timeline.mjs';

// protects=a token query value never reaches timeline.jsonl or the video; fails_when=token=abc123 survives masking; no_claim=only the query string, not headers or bodies (never captured)
test('masking replaces a token query value with ***', () => {
  // Arrange
  const url = 'http://127.0.0.1:3000/data.json?token=abc123';

  // Act
  const masked = maskUrl(url);

  // Assert
  assert.equal(masked, 'http://127.0.0.1:3000/data.json?token=***');
});

// protects=harmless query values stay readable in the API panel; fails_when=id=5 is masked or re-encoded; no_claim=none beyond protects
test('masking keeps a harmless id=5 query value as is', () => {
  // Arrange
  const url = 'http://127.0.0.1:3000/data.json?token=abc123&id=5';

  // Act
  const masked = maskUrl(url);

  // Assert
  assert.equal(masked, 'http://127.0.0.1:3000/data.json?token=***&id=5');
});

// protects=long opaque values (signed blobs, JWTs under odd keys) are hidden; fails_when=a 41-char value shows, or a 40-char value is hidden; no_claim=does not detect short secrets under harmless keys
test('masking hides a query value longer than 40 characters and keeps one of exactly 40', () => {
  // Arrange
  const url = `http://x/a?blob=${'a'.repeat(41)}&ref=${'b'.repeat(40)}`;

  // Act
  const masked = maskUrl(url);

  // Assert
  assert.equal(masked, `http://x/a?blob=***&ref=${'b'.repeat(40)}`);
});

// protects=an API row shows at most 3 query lines and counts the rest as ほか N 項目; fails_when=all 5 lines show, or the overflow line is missing or miscounted; no_claim=the canned timeline stands in for a recorded one; no browser or ffmpeg involved
test('an API row with 5 query params draws 3 key=value lines and ほか 2 項目', () => {
  // Arrange
  const plan = {
    name: 'demo',
    lang: 'ja',
    title: 'Demo',
    goal: 'Rows fold extra params',
    environment: ['http://127.0.0.1'],
    steps: [{ title: 'Search', checks: ['Results show'] }],
  };
  const events = [
    { t: 0, type: 'video-start', epochMs: 0 },
    { t: 100, type: 'step', n: 1 },
    { t: 500, type: 'act-start', text: 'Click Search' },
    { t: 600, type: 'request', id: 1, method: 'GET', url: 'http://127.0.0.1/search?q=a&page=2&sort=new&lang=ja&size=10', resourceType: 'fetch' },
    { t: 900, type: 'response', id: 1, status: 200, failed: false },
    { t: 2500, type: 'act-end', exitCode: 0 },
    { t: 2500, type: 'video-stop' },
  ];
  const segments = buildSegments(events);

  // Act
  const states = buildHudStates({ plan, events, segments, lang: 'ja' });
  const last = states.findLast((s) => s.kind === 'step');
  const html = hudHtml(last);

  // Assert
  assert.deepEqual(last.api.rows[0].params, ['q=a', 'page=2', 'sort=new']);
  assert.equal(last.api.rows[0].moreParams, 2);
  assert.ok(html.includes('ほか 2 項目'), 'the still draws the overflow line');
  assert.ok(!html.includes('lang=ja'), 'the 4th param is not drawn');
});
