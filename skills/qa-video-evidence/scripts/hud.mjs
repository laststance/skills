/**
 * HUD labels and markup for qa-video-evidence.
 *
 * `LABELS` is the one table of every string the video draws, per language.
 * `timeline.mjs` reads it to build display-ready HUD states; `hudHtml` draws
 * a state and reads nothing else. No I/O, no clock.
 */

/**
 * Pixel heights of the side panel's API block. `timeline.mjs` uses them to
 * decide how many rows fit, and `hudHtml` uses the same numbers in its CSS,
 * so what fits on paper fits on screen.
 */
export const API_LAYOUT = { block: 500, header: 32, earlier: 24, row: 30, param: 24, more: 24, gap: 8 };

/**
 * Every string drawn on a still, per render language. `{n}`, `{reason}` and
 * `{sec}` are filled by {@link fill}. Templates stay plain strings so the
 * labels of a still can be written into `hud-states.json`.
 */
export const LABELS = {
  ja: {
    checks: '確認事項',
    doing: '今していること',
    operations: '操作',
    api: 'API 通信(このステップ・実際の所要時間)',
    console: 'console のエラー・警告(このステップ)',
    none: '(なし)',
    noCalls: '(まだ通信なし)',
    pending: '通信中',
    earlier: '前に {n} 件',
    more: 'ほか {n} 項目',
    badge: '早送り: {reason} {sec} 秒',
    reasons: {
      preparing: '準備中',
      'next-step': '次のステップへ',
      'waiting-response': '応答待ち',
      'writing-notes': '観察を書いている',
    },
    verify: '確かめること',
    environment: '環境',
    recordedAt: '撮った日時',
    steps: 'ステップ',
    stepCount: '{n} 個',
    summary: 'まとめ',
    number: '#',
    result: '結果',
    videoTime: '動画の時刻',
    apiColumn: 'API',
    apiCount: '{n} 件',
    results: { ok: '問題なし', ng: '問題あり', skipped: '未実行' },
  },
  en: {
    checks: 'Checks',
    doing: 'Now doing',
    operations: 'Operations',
    api: 'API calls (this step, real duration)',
    console: 'console errors and warnings (this step)',
    none: '(none)',
    noCalls: '(no calls yet)',
    pending: 'pending',
    earlier: '{n} earlier',
    more: '{n} more',
    badge: 'Fast-forward: {reason} {sec} s',
    reasons: {
      preparing: 'preparing',
      'next-step': 'next step',
      'waiting-response': 'waiting for response',
      'writing-notes': 'writing notes',
    },
    verify: 'What to verify',
    environment: 'Environment',
    recordedAt: 'Recorded at',
    steps: 'Steps',
    stepCount: '{n}',
    summary: 'Summary',
    number: '#',
    result: 'Result',
    videoTime: 'Video time',
    apiColumn: 'API',
    apiCount: '{n}',
    results: { ok: 'OK', ng: 'Failed', skipped: 'Not run' },
  },
};

/**
 * Fill `{name}` slots of a label template.
 *
 * Called by `timeline.mjs` for badges and counts, and by `hudHtml` for the
 * `前に N 件` and `ほか N 項目` lines.
 *
 * @param template - A template from {@link LABELS}.
 * @param values - Slot values by name.
 * @returns The template with every known slot replaced.
 *
 * @example
 * ```js
 * fill(LABELS.ja.more, { n: 2 }); // 'ほか 2 項目'
 * ```
 */
export function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (slot, name) => (name in values ? String(values[name]) : slot));
}

const COLORS = {
  band: '#111827',
  panel: '#0b1220',
  text: '#e5e7eb',
  muted: '#9ca3af',
  accent: '#f59e0b',
  ok: '#4ade80',
  fail: '#f87171',
  pending: '#facc15',
};

const SANS = `"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans CJK JP", "Noto Sans JP", system-ui, sans-serif`;
const MONO = `"SF Mono", Menlo, Consolas, ${SANS}`;

/** Escape text for HTML element content and attribute values. */
function esc(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const BASE_CSS = `
html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; background: transparent; }
body { position: relative; font-family: ${SANS}; color: ${COLORS.text}; }
* { box-sizing: border-box; }
.muted { color: ${COLORS.muted}; }
.accent { color: ${COLORS.accent}; }
.ok { color: ${COLORS.ok}; }
.fail { color: ${COLORS.fail}; }
.pending { color: ${COLORS.pending}; }
.nowrap { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;

const STEP_CSS = `
.band { position: absolute; left: 0; top: 0; width: 1920px; height: 280px; background: ${COLORS.band}; }
.panel { position: absolute; left: 1280px; top: 280px; width: 640px; height: 800px; background: ${COLORS.panel}; padding: 16px 24px 0; }
.left { position: absolute; left: 32px; top: 20px; width: 980px; }
.right { position: absolute; left: 1060px; top: 70px; width: 828px; }
.clockrow { position: absolute; right: 32px; top: 18px; display: flex; align-items: center; gap: 16px; }
.clock { font: 600 36px/44px ${MONO}; }
.ff { background: ${COLORS.pending}; color: ${COLORS.band}; font-size: 22px; font-weight: 700; line-height: 32px; padding: 0 14px; border-radius: 8px; }
.titlerow { display: flex; align-items: center; gap: 16px; height: 44px; }
.n { background: ${COLORS.accent}; color: ${COLORS.band}; font-size: 24px; font-weight: 800; line-height: 36px; padding: 0 14px; border-radius: 8px; }
.steptitle { font-size: 32px; font-weight: 700; }
.label { color: ${COLORS.muted}; font-size: 19px; line-height: 24px; }
.checks { margin-top: 14px; }
.check { font-size: 24px; line-height: 40px; }
.doing { font-size: 24px; line-height: 32px; height: 32px; margin-bottom: 8px; }
.op { font-size: 20px; line-height: 24px; }
.mark { display: inline-block; width: 34px; }
.api { height: ${API_LAYOUT.block}px; overflow: hidden; }
.console { height: 280px; overflow: hidden; }
.ph { height: ${API_LAYOUT.header}px; line-height: ${API_LAYOUT.header}px; font-size: 19px; font-weight: 700; color: ${COLORS.muted}; }
.earlier { height: ${API_LAYOUT.earlier}px; line-height: ${API_LAYOUT.earlier}px; font-size: 17px; color: ${COLORS.muted}; }
.row { height: ${API_LAYOUT.row}px; line-height: ${API_LAYOUT.row}px; display: flex; gap: 12px; font: 500 18px/${API_LAYOUT.row}px ${MONO}; }
.row .status { width: 48px; }
.row .method { width: 64px; color: ${COLORS.muted}; }
.row .path { flex: 1; }
.row .duration { text-align: right; }
.param, .more { height: ${API_LAYOUT.param}px; line-height: ${API_LAYOUT.param}px; padding-left: 60px; font: 17px/${API_LAYOUT.param}px ${MONO}; color: ${COLORS.muted}; }
.gap { height: ${API_LAYOUT.gap}px; }
.log { font: 15px/19px ${MONO}; margin-bottom: 2px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-all; }
`;

const CARD_CSS = `
.card { position: absolute; inset: 0; background: rgba(10, 14, 22, 0.92); padding: 120px 200px; }
.card h1 { margin: 0 0 56px; font-size: 64px; line-height: 1.2; font-weight: 800; }
.card h2 { margin: 0 0 40px; font-size: 52px; font-weight: 800; }
.field { margin-bottom: 28px; }
.field .k { color: ${COLORS.muted}; font-size: 26px; line-height: 36px; }
.field .v { font-size: 34px; line-height: 46px; }
.stepline { font-size: 40px; line-height: 72px; }
.stepline .num { display: inline-block; width: 80px; color: ${COLORS.accent}; font-weight: 800; }
table { border-collapse: collapse; width: 100%; font-size: 32px; }
th { text-align: left; color: ${COLORS.muted}; font-size: 24px; font-weight: 600; padding: 0 24px 16px 0; }
td { padding: 14px 24px 14px 0; vertical-align: top; border-top: 1px solid #1f2937; }
td .note { font-size: 24px; color: ${COLORS.muted}; }
`;

/** Wrap a body in a 1920×1080 transparent page with the given CSS. */
function page(css, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}${css}</style></head><body>${body}</body></html>`;
}

/** Mark and color class per check status. A passed check returns to plain text. */
const CHECK_LOOK = {
  idle: { mark: '', cls: '' },
  current: { mark: '▶', cls: 'accent' },
  pass: { mark: '', cls: '' },
  fail: { mark: '✕', cls: 'fail' },
};

/** Mark and color class per operation status. */
const OPERATION_LOOK = {
  past: { mark: '', cls: '' },
  current: { mark: '▶', cls: 'accent' },
  future: { mark: '', cls: 'muted' },
};

/** Color class for an API row's status cell. */
function statusClass(status) {
  // Pending rows show `…`, failed rows `ERR`; HTTP errors share the fail color.
  if (status === '…') return 'pending';
  if (status === 'ERR' || Number(status) >= 400) return 'fail';
  return 'ok';
}

/** Draw one line with a fixed-width mark column. */
function markedLine(cls, look, text) {
  return `<div class="${cls} ${look.cls} nowrap"><span class="mark">${look.mark}</span>${esc(text)}</div>`;
}

/** The top band, side panel and transparent app hole of a step still. */
function stepBody(state) {
  const { labels } = state;
  const badge = state.badge ? `<div class="ff">${esc(state.badge)}</div>` : '';
  const clock = `<div class="clockrow">${badge}<div class="clock">${esc(state.clock)}</div></div>`;
  // Before the first `step` event the top band holds only the clock.
  const top = state.step
    ? `<div class="left">
         <div class="titlerow"><span class="n">${state.step.n}/${state.step.total}</span><span class="steptitle nowrap">${esc(state.step.title)}</span></div>
         <div class="checks"><div class="label">${esc(labels.checks)}</div>
           ${state.checks.map((c) => markedLine('check', CHECK_LOOK[c.status], c.text)).join('')}</div>
       </div>
       <div class="right">
         <div class="label">${esc(labels.doing)}</div>
         <div class="doing nowrap">${esc(state.doing ?? '')}</div>
         <div class="label">${esc(labels.operations)}</div>
         ${state.operations.map((o) => markedLine('op', OPERATION_LOOK[o.status], o.text)).join('')}
       </div>`
    : '';
  const earlier = state.api.hiddenBefore > 0 ? `<div class="earlier">${esc(fill(labels.earlier, { n: state.api.hiddenBefore }))}</div>` : '';
  const calls = state.api.rows
    .map((row) => {
      const durationCls = row.status === '…' ? 'pending' : row.status === 'ERR' ? 'fail' : '';
      const params = row.params.map((p) => `<div class="param nowrap">${esc(p)}</div>`).join('');
      const more = row.moreParams > 0 ? `<div class="more">${esc(fill(labels.more, { n: row.moreParams }))}</div>` : '';
      return `<div class="row"><span class="status ${statusClass(row.status)}">${esc(row.status)}</span><span class="method">${esc(row.method)}</span><span class="path nowrap">${esc(row.path)}</span><span class="duration ${durationCls}">${esc(row.duration)}</span></div>${params}${more}<div class="gap"></div>`;
    })
    .join('');
  const rows = calls || `<div class="log muted">${esc(labels.noCalls)}</div>`;
  const logs = state.console.length
    ? state.console.map((c) => `<div class="log ${c.level === 'error' ? 'fail' : 'pending'}">${esc(c.text)}</div>`).join('')
    : `<div class="log muted">${esc(labels.none)}</div>`;
  const panel = `<div class="panel">
      <div class="api"><div class="ph nowrap">${esc(labels.api)}</div>${earlier}${rows}</div>
      <div class="console"><div class="ph nowrap">${esc(labels.console)}</div>${logs}</div>
    </div>`;
  return `<div class="band">${clock}${top}</div>${panel}`;
}

/** Title card: plan title, goal, environment, recording time, step count. */
function titleBody(state) {
  const { card, labels } = state;
  const field = (k, v) => `<div class="field"><div class="k">${esc(k)}</div><div class="v">${v}</div></div>`;
  return `<div class="card"><h1>${esc(card.title)}</h1>
    ${field(labels.verify, esc(card.goal))}
    ${field(labels.environment, card.environment.map(esc).join('<br>'))}
    ${field(labels.recordedAt, esc(card.recordedAt))}
    ${field(labels.steps, esc(card.stepCount))}</div>`;
}

/** Step list card: every step's number and title. */
function stepsBody(state) {
  const lines = state.card.steps.map((s) => `<div class="stepline nowrap"><span class="num">${s.n}</span>${esc(s.title)}</div>`).join('');
  return `<div class="card"><h2>${esc(state.labels.steps)}</h2>${lines}</div>`;
}

/** Color class per summary result string, matched against the still's own result labels. */
function resultClass(row, labels) {
  if (row.result === labels.results.ok) return 'ok';
  if (row.result === labels.results.ng) return 'fail';
  return 'muted';
}

/** Summary card: one table row per step with result, video time and API count. */
function summaryBody(state) {
  const { labels } = state;
  const head = [labels.number, labels.steps, labels.result, labels.videoTime, labels.apiColumn].map((h) => `<th>${esc(h)}</th>`).join('');
  const rows = state.summary
    .map((row) => {
      const note = row.note ? `<div class="note">${esc(row.note)}</div>` : '';
      return `<tr><td>${row.n}</td><td>${esc(row.title)}</td><td><span class="${resultClass(row, labels)}">${esc(row.result)}</span>${note}</td><td>${esc(row.videoTime)}</td><td>${esc(row.api)}</td></tr>`;
    })
    .join('');
  return `<div class="card"><h2>${esc(labels.summary)}</h2><table><tr>${head}</tr>${rows}</table></div>`;
}

/** One renderer per still kind. */
const BODIES = {
  title: (state) => page(CARD_CSS, titleBody(state)),
  steps: (state) => page(CARD_CSS, stepsBody(state)),
  step: (state) => page(STEP_CSS, stepBody(state)),
  summary: (state) => page(CARD_CSS, summaryBody(state)),
};

/**
 * Draw one HUD still as a full 1920×1080 HTML page.
 *
 * `render` loads the page in the run's HUD session and saves a
 * transparent PNG that `ffmpeg` lays over the video. A step still is opaque
 * in the top band and side panel and transparent over the app; a card still
 * is a 0.92-alpha dark sheet over `first.png` or `last.png`. Reads only the
 * state it is given: every string, label included, comes from `state`.
 *
 * @param state - One entry of `hud-states.json`, as built by `buildHudStates`.
 * @returns A complete HTML document.
 *
 * @example
 * ```js
 * await page.setContent(hudHtml(states[0]));
 * ```
 */
export function hudHtml(state) {
  return BODIES[state.kind](state);
}
