import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hudHtml } from '../scripts/hud.mjs';
import { maskText, maskUrl } from '../scripts/mask.mjs';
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

// protects=a secret inside a structured query value never reaches timeline.jsonl or the video, and an ordinary value stays readable; fails_when=an inner token or password shows, raw or percent-encoded, in a query, fragment or path, or a plain word, number, date, list or path is masked; no_claim=a harmless structured value is hidden too
test('masking shows a plain query value and hides one that holds a URL, JSON or another query', () => {
  // Arrange
  const urls = [
    'http://127.0.0.1:3000/login?next=http://b.example/y?token=abc123',
    'http://127.0.0.1:3000/login?next=%2Fcb%3Ftoken%3Dabc123&id=5',
    'http://127.0.0.1:3000/login?next=%2Fcb%23access_token%3Dabc123',
    'http://127.0.0.1:3000/login?next=%2Freset%2F8f3kd92mfa01lq7x',
    'http://127.0.0.1:3000/proxy/http://ada:hunter2@b.example/y',
    'http://127.0.0.1:3000/x?where=%7B%22id%22%3A5%7D&email=a@b.example&next=http://localhost:3000&id=5',
    'http://127.0.0.1:3000/find?q=is+it+ready%3F&day=2026/12/24&id=5b1f6c1e-9d0a-4c57-8a53-0f1c2d3e4f5a',
    'http://127.0.0.1:3000/find?response_type=code&from=2026-12-01T00:00:00Z&type=image/png&scope=read:user&filter[status]=open&ids=1,2',
    'http://127.0.0.1:3000/find?q=%E6%A4%9C%E7%B4%A2&sort=-created&next=/orders/42',
  ];

  // Act
  const masked = urls.map(maskUrl);

  // Assert
  assert.deepEqual(masked, [
    'http://127.0.0.1:3000/login?next=***',
    'http://127.0.0.1:3000/login?next=***&id=5',
    'http://127.0.0.1:3000/login?next=***',
    'http://127.0.0.1:3000/login?next=***',
    'http://127.0.0.1:3000/proxy/http://ada:***@b.example/y',
    'http://127.0.0.1:3000/x?where=***&email=***&next=***&id=5',
    'http://127.0.0.1:3000/find?q=is+it+ready%3F&day=2026/12/24&id=5b1f6c1e-9d0a-4c57-8a53-0f1c2d3e4f5a',
    'http://127.0.0.1:3000/find?response_type=code&from=2026-12-01T00:00:00Z&type=image/png&scope=read:user&filter[status]=open&ids=1,2',
    'http://127.0.0.1:3000/find?q=%E6%A4%9C%E7%B4%A2&sort=-created&next=/orders/42',
  ]);
});

// protects=ids in a URL path (a session id, a project id) never reach timeline.jsonl or the video; fails_when=a UUID, or a run of 16 letters and digits, shows in full; no_claim=opaque ids shorter than 16 characters and letter-only ones are not detected
test('masking cuts an opaque path segment to its first 4 characters', () => {
  // Arrange
  const urls = [
    'https://storage.example.com/8f3kd92mfa01lq7x/1765771200000__5b1f6c1e-9d0a-4c57-8a53-0f1c2d3e4f5a/3?id=5',
    'http://127.0.0.1:3000/uploads/5B1F6C1E-9D0A-4C57-8A53-0F1C2D3E4F5A.png',
    'http://127.0.0.1:3000/run_abcdefghijklmno1',
  ];

  // Act
  const masked = urls.map(maskUrl);

  // Assert
  assert.deepEqual(masked, ['https://storage.example.com/8f3k***/1765***/3?id=5', 'http://127.0.0.1:3000/uploads/5B1F***', 'http://127.0.0.1:3000/run_***']);
});

// protects=a readable path stays readable in the API panel, and the host is never cut; fails_when=a slug, a short id, a file name, a 15-character run or an opaque host is masked; no_claim=none beyond protects
test('masking keeps readable path segments and an opaque-looking host as is', () => {
  // Arrange
  const urls = [
    'https://abc123def456ghi789.cloudfront.net/x',
    'http://user@127.0.0.1:3000/data.json',
    'http://127.0.0.1:3000/blog/how-to-configure-the-thing-properly',
    'http://127.0.0.1:3000/blog/2026-12-15-release-notes-for-v2',
    'http://127.0.0.1:3000/internationalization/42/abcdefghijklmn1',
  ];

  // Act
  const masked = urls.map(maskUrl);

  // Assert
  assert.deepEqual(masked, [
    'https://abc123def456ghi789.cloudfront.net/x',
    'http://user@127.0.0.1:3000/data.json',
    'http://127.0.0.1:3000/blog/how-to-configure-the-thing-properly',
    'http://127.0.0.1:3000/blog/2026-12-15-release-notes-for-v2',
    'http://127.0.0.1:3000/internationalization/42/abcdefghijklmn1',
  ]);
});

// protects=a secret in a URL inside a console line never reaches timeline.jsonl or the video; fails_when=any URL of the line, joined by a comma or relative, keeps its token, a URL keeps its password, or the text around a URL changes; no_claim=secrets outside a URL are not masked
test('masking a console line masks every URL in it and keeps the text and punctuation around them', () => {
  // Arrange
  const lines = [
    'GET http://127.0.0.1/x?token=abc123&id=5 failed',
    `Access to fetch at 'https://a.example/x?token=abc123' from origin "http://127.0.0.1:3000" was blocked.`,
    'Retry (see https://a.example/x?id=5&token=abc123). Then wss://b.example/live?key=abc123, or <https://c.example/?sig=abc123>!',
    `{"url":"https://a.example/o'brien?token=abc123","error":"timeout"}`,
    'failed: http://a.example/x,http://ada:hunter2@b.example/y?id=5&token=abc123',
    'Request failed (GET /api/x?id=5&token=abc123): 401',
    "Sign-in failed: /login?password=it's?abc123 and /cb#access_token=abc123&id=5.",
    'Is the server ready? Port #3 = open',
    "R&D: /app?tab=2#/home, foo?.bar() && x, it's /o'brien?id=5",
    '{"email":"a@b.example","url":"http://localhost:3000"}',
    '{"url":"https://h/x?token=abc=","error":"timeout","next":"/x?q=","n":1}',
    'GET /orders;jsessionid=abc123/items?page=2&sort=name',
    'Retry https://a.example/x#tab,https://b.example/y?id=5',
  ];

  // Act
  const masked = lines.map(maskText);

  // Assert
  assert.deepEqual(masked, [
    'GET http://127.0.0.1/x?token=***&id=5 failed',
    `Access to fetch at 'https://a.example/x?token=***' from origin "http://127.0.0.1:3000" was blocked.`,
    'Retry (see https://a.example/x?id=5&token=***). Then wss://b.example/live?key=***, or <https://c.example/?sig=***>!',
    `{"url":"https://a.example/o'brien?token=***","error":"timeout"}`,
    'failed: http://a.example/x,http://ada:***@b.example/y?id=5&token=***',
    'Request failed (GET /api/x?id=5&token=***): 401',
    'Sign-in failed: /login?password=*** and /cb#access_token=***&id=5.',
    'Is the server ready? Port #3 = open',
    "R&D: /app?tab=2#/home, foo?.bar() && x, it's /o'brien?id=5",
    '{"email":"a@b.example","url":"http://localhost:3000"}',
    '{"url":"https://h/x?token=***","error":"timeout","next":"/x?q=","n":1}',
    'GET /orders;jsessionid=***/items?page=2&sort=name',
    'Retry https://a.example/x,https://b.example/y?id=5',
  ]);
});

// protects=Japanese text around a URL stays readable, and only the URL is masked; fails_when=the port, a plain value or the text after a URL is hidden, or a secret or a long id after the cut shows; no_claim=scripts other than Japanese
test('masking keeps Japanese text that follows a URL with no space', () => {
  // Arrange
  const lines = [
    '開発サーバー（http://localhost:3000）',
    'http://localhost:3000で確認',
    'URLが/orders?status=openになることを確認。',
    '（http://localhost:3000/orders?status=open）を開く',
    '/a?x=1、/b?token=abc123を開いて、一覧の先頭に新しい注文が出ることと、件数が一つ増えることを確認する。',
    'https://x.com/a。を/AKIAIOSFODNN7EXAMPLE12',
    'https://x.com/a。を?token=abc123',
  ];

  // Act
  const masked = lines.map(maskText);

  // Assert
  assert.deepEqual(masked, [
    '開発サーバー（http://localhost:3000）',
    'http://localhost:3000で確認',
    'URLが/orders?status=openになることを確認。',
    '（http://localhost:3000/orders?status=open）を開く',
    '/a?x=1、/b?token=***を開いて、一覧の先頭に新しい注文が出ることと、件数が一つ増えることを確認する。',
    'https://x.com/a。を/AKIA***',
    'https://x.com/a。を?token=***',
  ]);
});

// protects=no way to write a URL in a console line gets a secret onto the video; fails_when=any shape of URL below, in any of the wrappings, still shows the secret; no_claim=the shapes and secrets listed; a long id in a relative path is documented as kept
test('masking hides the secret in every shape of URL a console line can hold', () => {
  // Arrange
  const core = '8f3kd92mfa01lq7x';
  const secrets = [core, `-${core}`, `.${core}`, `@${core}`, `#${core}`, `a#${core}`, `it's${core}`, `${core}-_=`];
  // Kept apart from the scheme: a secret scanner would take the whole as a real login.
  const ada = (password) => `ada:${password}@h`;
  const shapes = (secret) => [
    `http://h/x?token=${secret}`,
    `http://h/x?a=1&token=${secret}`,
    `http://h/x?a=1?token=${secret}`,
    `http://h/x?filter='open'&token=${secret}`,
    `http://h/x?filter="open"&token=${secret}`,
    `http://h/x?token='${secret}'`,
    `http://h/x?token="${secret}"`,
    `http://h/x#access_token=${secret}`,
    `http://h/#/reset/${secret}`,
    `http://h/reset/${secret}`,
    `http://${ada(secret)}/x`,
    `http://h/x,http://${ada(secret)}/y`,
    `http://h/proxy/http://${ada(secret)}/y`,
    `http://h/proxy?http://${ada(secret)}/y`,
    `http://h/x?next=http://h/reset/${secret}`,
    `http://h/x?next=http%3A%2F%2Fada%3A${encodeURIComponent(secret)}%40h%2F`,
    `http://h/x?next=http%3A%2F%2Fh%2F%23%2Freset%2F${encodeURIComponent(secret)}`,
    `http://h/x?next=%2Freset%2F${encodeURIComponent(secret)}`,
    `http://h/x?next=%2Fcb%23access_token%3D${encodeURIComponent(secret)}`,
    `http://h/x?next=%2Fa%3Fnext%3D%252Fcb%253Ftoken%253D${encodeURIComponent(encodeURIComponent(secret))}`,
    `http://h/x?state=a%3D1%26token%3D${encodeURIComponent(secret)}`,
    `http://h/x?s=n%3D%252Freset%252F${encodeURIComponent(encodeURIComponent(secret))}`,
    `http://h/x?data=%7B%22token%22%3A%22${encodeURIComponent(secret)}%22%7D`,
    `http://h/x?q=hello world&token=${secret}`,
    `http://h/x?next=http://localhost:3000&password=${secret}&id=5`,
    `http://h/x?next=http://${ada(`a&${secret}`)}/y`,
    `http://h/x?next=http://[::1]:3000&token=${secret}`,
    `http://h/x?next=http%3A%2F%2Fada%3Ap%20${encodeURIComponent(secret)}%40h`,
    `http://h/x?next=%2Fcb%23%2574oken%3D${encodeURIComponent(encodeURIComponent(secret))}`,
    `http://h/x?%74oken=${secret}`,
    `http://h/x?${core}`,
    `http://h/x;jsessionid=${secret}/y`,
    `https://${core}@h/x`,
    `https://${ada(`3000&${secret}`)}/x`,
    `postgres://${ada(`demo;${secret}`)}/orders`,
    `postgres://${ada(`${core}#x`)}/orders`,
    `postgres://${ada(`${core}/x`)}/orders`,
    `postgres://${ada(`${core}?x`)}/orders`,
    `http://h/x?next=/callback?state=${secret}&id=5`,
    `http://h/x?next=http://${ada(`${secret}&k=1`)}/y`,
    `postgres://${ada(`${secret}&token=1`)}:5432/orders`,
    `http://h/x?data={"token":"${secret}"}`,
    `http://h/x#data={"a":"x","token":"${secret}"}`,
    `/x?token=${secret}`,
    `/x?a=1&token=${secret}`,
    `/x?a=1?token=${secret}`,
    `/x?filter='open'&token=${secret}`,
    `/x?filter="open"&token=${secret}`,
    `/x?token='${secret}'`,
    `/x?filter={"id":5}&token=${secret}`,
    `/x?q=hello world&token=${secret}`,
    `/x?data={"a":"x","token":"${secret}"}`,
    `/x?token="${secret}"`,
    `/x?state=a%3D1%26token%3D${encodeURIComponent(secret)}`,
    `/x?next=%2Freset%2F${encodeURIComponent(secret)}`,
    `/x?a=1#access_token=${secret}`,
    `/cb#access_token=${secret}`,
    `/#/access_token=${secret}&expires_in=3600`,
    `/x?filter/token=${secret}&id=5`,
    `/x?data={"label":"[QA]","token":"${secret}"}&id=5`,
    `/x?${core}`,
    `/x;jsessionid=${secret}/items?page=2`,
    `http://h/orders;id=${secret}/items`,
    `/login?password=abc'-${secret}`,
    `/login?password=abc'!${secret}`,
    `/x?data={"password":"a&${secret}&b"}&id=5`,
    `/proxy;next=https://${ada(secret)}/path`,
    `https://h/x?state=%27password%27%3A%27${encodeURIComponent(secret)}%27`,
    `/#/reset/${secret}`,
    `/x?data={"o":{"b":1},"token":"${secret}"}&id=5`,
    `/#/cb?token=${secret}`,
  ];
  const wrappings = [(url) => url, (url) => `GET ${url} 401`, (url) => `"${url}"`, (url) => `'${url}',`, (url) => `(see ${url}).`, (url) => `{"url":"${url}","n":1}`, (url) => `/a?b=1,${url}`, (url) => `${url},${url}`];

  // Act
  const lines = secrets.flatMap(shapes).flatMap((url) => wrappings.map((wrap) => wrap(url)));
  const shown = lines.filter((line) => maskText(line).includes(core));

  // Assert
  assert.deepEqual(shown, []);
});

// protects=console text with no URL reaches the video word for word; fails_when=anything in it is masked or cut; no_claim=none beyond protects
test('masking leaves a console line with no URL unchanged', () => {
  // Arrange
  const line = 'TypeError: token=abc123 at /src/5b1f6c1e-9d0a-4c57-8a53-0f1c2d3e4f5a.js:12:5 // see docs';

  // Act
  const masked = maskText(line);

  // Assert
  assert.equal(masked, line);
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
