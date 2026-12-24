/**
 * Pure URL masking for qa-video-evidence.
 *
 * The CLI masks every request URL and every URL in a console line as it
 * drains the browser queue, before they reach `timeline.jsonl`. The HUD and
 * `summary.json` only ever see the masked form. No I/O, no clock.
 */

/** Query keys whose value is always replaced with `***`. */
const SECRET_KEY = /token|secret|signature|sig|credential|password|passwd|auth|session|cookie|key|code|^x-amz-|^x-goog-/i;

/** Values longer than this many characters are replaced with `***`. */
const MAX_VALUE_LENGTH = 40;

/** How many `key=value` lines one API row shows before `ほか N 項目`. */
const MAX_PARAM_LINES = 3;

/** What a decoded value may hold to be shown: words, numbers, dates, lists, a simple path. A `?` may end it. */
const PLAIN = /^[\p{L}\p{M}\p{N} _.,:/~*+\-$!()|]*\??$/u;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The start of an absolute URL. The bounded scheme keeps the search fast on a long line with no URL. */
const SCHEME = /[a-z][a-z0-9+.-]{0,30}:\/\//gi;

/** An absolute URL at the very start of the text. */
const NEXT_URL = /^[a-z][a-z0-9+.-]{0,30}:\/\//i;

/** Where text with no space before it goes on after a URL: at CJK punctuation, or where a CJK letter follows a Latin one or a digit (`:3000で`). */
const CJK_TEXT = /[\u3001-\u3003\u3008-\u3011\u3014-\u301b\uff01-\uff0f\uff1a-\uff20\uff3b-\uff3d\uff5b-\uff65\u2026\u30fb]|(?<=[a-z0-9])[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/iu;

/** Where the query, fragment or path parameters of a URL start. */
const SEPARATOR = /[?&#]|;[\w-]+=/g;

/**
 * Decode one `application/x-www-form-urlencoded` component, keeping the raw
 * text when it is not valid percent-encoding.
 *
 * @param text - Raw key or value from a query string.
 * @returns The decoded text, or `text` unchanged when decoding throws.
 */
function decodeComponent(text) {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return text;
  }
}

/** Whether text looks like a long id or token: a UUID, or 16 or more letters and digits in a row with at least one digit. */
function isOpaque(text) {
  return UUID.test(text) || Boolean(text.match(/[a-z0-9]{16,}/gi)?.some((run) => /\d/.test(run)));
}

/**
 * Cut every opaque path segment to its first 4 characters, and mask the
 * parameters of a segment (`/orders;jsessionid=…/items`) like query pairs.
 */
function maskPath(path) {
  // `***` and not `…`: `urlPath` would percent-encode `…`.
  const cut = (part) => (isOpaque(part) ? `${part.slice(0, 4)}***` : part);
  return path.split('/').map((segment) => segment.split(';').map((part, i) => (i === 0 ? cut(part) : cut(maskPart(part)))).join(';')).join('/');
}

/**
 * Whether a decoded query value is safe to show. Only a plain value is: one
 * that holds a URL, JSON, another query or an address is hidden whole, because
 * a secret can sit anywhere in it.
 */
function isPlainValue(value) {
  if (value.length > MAX_VALUE_LENGTH || !PLAIN.test(value) || value.includes('//')) return false;
  if ([...value.matchAll(/([\w-]+)\s*:/g)].some(([, key]) => SECRET_KEY.test(key))) return false;
  // A bare id stays readable; one inside a path is masked there, so it is masked here.
  return !value.includes('/') || maskPath(value) === value;
}

/** Mask one part of a query or fragment: `key=value`, or text with no `=`. */
function maskPart(part) {
  const eq = part.indexOf('=');
  const key = decodeComponent(eq === -1 ? part : part.slice(0, eq));
  // `[` and `]` are common in keys: `filter[status]=open`.
  if (!isPlainValue(key.replace(/[[\]]/g, '')) || isOpaque(key)) return '***';
  if (eq === -1) return SECRET_KEY.test(key) ? `${part}=***` : part;
  return SECRET_KEY.test(key) || !isPlainValue(decodeComponent(part.slice(eq + 1))) ? `${part.slice(0, eq)}=***` : part;
}

/**
 * Mask a query or fragment part by part.
 *
 * @param query - Text from its first `?`, `&` or `#` on.
 * @returns The text with every value that is not plain replaced by `***`. A
 *   second `?` belongs to the value it is in. What follows a masked value goes
 *   with it after a `#` (`password=a#b`) and until its brackets close
 *   (`data={"a":"b&c"}`).
 */
function maskQuery(query) {
  const [, ...tokens] = query.split(/(^\?|[&#])/);
  let out = '';
  let masked = false;
  let open = 0;
  for (let i = 0; i < tokens.length; i += 2) {
    const [separator, part] = [tokens[i], tokens[i + 1]];
    const goesOn = masked && (separator === '#' || open > 0);
    open += (part.match(/[{[]/g)?.length ?? 0) - (part.match(/[}\]]/g)?.length ?? 0);
    if (goesOn) continue;
    const safe = part === '' ? '' : maskPart(part);
    masked = safe !== part;
    out += separator + safe;
  }
  return out;
}

/** Mask one URL with no query: the userinfo password (the user stays, unless it is a token itself) and opaque path segments. */
function maskBase(base) {
  const [, scheme, authority, path] = base.match(/^([a-z][a-z0-9+.:-]*:\/\/)([^/]*)([^]*)$/i) ?? [null, '', '', base];
  const at = authority.lastIndexOf('@');
  // A character no host has means that this is not where a host ends: hide it all.
  if (/[^\p{L}\p{N}._~%:[\],-]/u.test(authority.slice(at + 1))) return `${scheme}***`;
  // With no `@`, only a port may follow the host: `user:pw` is the start of a password that a raw `/`, `?` or `#` cut off.
  if (at === -1 && !/^(\[[^\]]*\]|[^:]*)(:\d*)*$/.test(authority)) return `${scheme}***`;
  if (at === -1) return scheme + authority + maskPath(path);
  const [user, ...password] = authority.slice(0, at).split(':');
  return `${scheme}${isOpaque(user) ? '***' : user}${password.length > 0 ? ':***' : ''}${authority.slice(at)}${maskPath(path)}`;
}

/** Mask a URL with no query whose path can hold more of them: `/proxy/http://…`. */
function maskBases(base) {
  return base.split(/(?<![a-z0-9+.-])(?=[a-z][a-z0-9+.-]{0,30}:\/\/)/i).map(maskBase).join('');
}

/**
 * Mask the query string, opaque path segments and userinfo password of a URL.
 *
 * Called by the CLI's drain on every `request` event, and by {@link maskText}
 * for console lines, so `timeline.jsonl` and `summary.json` never hold an
 * unmasked value. Keeps the original encoding of what it does not mask. Drops
 * the fragment: it is never sent to the server, and OAuth puts tokens there.
 *
 * @param url - A URL as Playwright or the page reports it.
 * @returns The masked URL.
 *
 * @example
 * ```js
 * maskUrl('http://127.0.0.1/data.json?token=abc123&id=5');
 * // 'http://127.0.0.1/data.json?token=***&id=5'
 * ```
 */
export function maskUrl(url) {
  const sent = url.split('#', 1)[0];
  const base = sent.split('?', 1)[0];
  return maskBases(base) + maskQuery(sent.slice(base.length));
}

/**
 * Where the URL that starts at `from` ends in a word of a console line.
 *
 * In quotes (`{"url":"…"}`) it ends at the closing one: not inside `{}` or
 * `[]`, and only where a delimiter or the end follows, so `o'brien` and
 * `token="…"` go on. Otherwise it runs to the end of the word, without the
 * punctuation of the sentence. A comma ends it when another URL follows, and
 * {@link CJK_TEXT} always: Japanese puts no space after a URL.
 *
 * @param word - Text with no space in it.
 * @param since - Where the part of `word` that is not masked yet starts.
 * @param from - Where the URL starts.
 * @returns The index after the URL.
 */
function urlEnd(word, since, from) {
  let before = from - 1;
  while (before >= since && !'"\'`'.includes(word[before])) before -= 1;
  const quote = before >= since ? word[before] : null;
  let depth = 0;
  let inValue = false;
  for (let i = from; i < word.length; i += 1) {
    if ('{['.includes(word[i])) depth += 1;
    else if ('}]'.includes(word[i])) depth -= 1;
    else if (word[i] === quote && depth <= 0 && /[,:}\])>]|^$/.test(word[i + 1] ?? '')) return i;
    // JSON or a quoted string in the URL: a comma in it joins no URLs. An apostrophe in a word is neither.
    inValue ||= '"`{'.includes(word[i]) || (word[i] === "'" && word[i - 1] === '=');
    if (word[i] === ',' && !inValue && NEXT_URL.test(word.slice(i + 1, i + 35))) return i;
    if (word[i] > '\u007f' && !inValue && CJK_TEXT.test(word.slice(i - 1, i + 1))) return i;
  }
  // The lookbehind starts each try at the head of a run, so a long `.....` stays fast.
  const tail = word.slice(from).match(/(?<![)\]}>.,;:!?"'`])[)\]}>.,;:!?"'`]+$/)?.[0] ?? '';
  return word.length - tail.length;
}

/** The index of the first match of a global `pattern` at or after `since`, or -1. */
function searchFrom(pattern, text, since) {
  pattern.lastIndex = since;
  return pattern.exec(text)?.index ?? -1;
}

/** Mask a relative URL from its first separator on. A `;` starts a parameter of the path, which can go on after it. */
function maskRelative(url) {
  const path = url.split(/[?&#]/, 1)[0];
  return maskBases(path) + maskQuery(url.slice(path.length));
}

/** Mask every URL in one word of a console line. */
function maskWord(word) {
  let out = '';
  let since = 0;
  let scheme = -2;
  let separator = -2;
  // Text right after a URL can be the rest of its path (`/a。を/<long id>`), so long ids in it are cut too.
  const between = (text) => (since > 0 && text[0] > '\u007f' ? maskPath(text) : text);
  for (;;) {
    // Search on only once the last hit is behind us, so a long list of URLs stays fast.
    if (scheme !== -1 && scheme < since) scheme = searchFrom(SCHEME, word, since);
    if (separator !== -1 && separator < since) separator = searchFrom(SEPARATOR, word, since);
    // With no scheme, it takes a `/` before the separator or a `=` after it to make a URL: `R&D` and `ready?` are text.
    const relative = separator !== -1 && (word.slice(since, separator).includes('/') || word.includes('=', separator));
    if (scheme === -1 && !relative) return out + between(word.slice(since));
    const absolute = scheme !== -1 && (!relative || scheme < separator);
    const from = absolute ? scheme : separator;
    const to = Math.max(urlEnd(word, since, from), from + 1);
    const url = word.slice(from, to);
    out += between(word.slice(since, from)) + (absolute ? maskUrl(url) : maskRelative(url));
    since = to;
  }
}

/**
 * Mask every URL inside free text.
 *
 * Called by the CLI's drain on every `console` event: an error line often
 * quotes the URL of a failed request. An absolute URL goes through
 * {@link maskUrl}; of a relative one (`/api/x?token=…`) only the query and
 * fragment are masked, because its path looks like any file path. Text with no
 * URL comes back unchanged.
 *
 * @param text - A console line as the page printed it.
 * @returns The line with its URLs masked.
 *
 * @example
 * ```js
 * maskText('GET http://127.0.0.1/x?token=abc123&id=5 failed');
 * // 'GET http://127.0.0.1/x?token=***&id=5 failed'
 * ```
 */
export function maskText(text) {
  return text.replace(/\S+/g, maskWord);
}

/** Split a masked URL into the part before `?` and its query pairs, empty ones dropped. */
function splitUrl(maskedUrl) {
  const [base, ...query] = maskedUrl.split('?');
  return { base, pairs: query.join('?').split('&').filter((pair) => pair !== '') };
}

/**
 * Turn a masked URL's query into the lines an API row shows under itself.
 *
 * Called by the timeline projection for each API row. Lines are decoded for
 * reading (`q=a b`, not `q=a+b`).
 *
 * @param maskedUrl - A URL that already went through {@link maskUrl}.
 * @returns `params`: up to 3 `key=value` lines in query order; `moreParams`:
 *   how many pairs did not fit (0 when all fit).
 *
 * @example
 * ```js
 * queryLines('http://x/a?a=1&b=2&c=3&d=4&e=5');
 * // { params: ['a=1', 'b=2', 'c=3'], moreParams: 2 }
 * ```
 */
export function queryLines(maskedUrl) {
  const lines = splitUrl(maskedUrl).pairs.map((pair) => {
    const eq = pair.indexOf('=');
    // A bare flag (`?debug`) shows as its key alone.
    if (eq === -1) return decodeComponent(pair);
    return `${decodeComponent(pair.slice(0, eq))}=${decodeComponent(pair.slice(eq + 1))}`;
  });
  return { params: lines.slice(0, MAX_PARAM_LINES), moreParams: Math.max(0, lines.length - MAX_PARAM_LINES) };
}

/**
 * The pathname of a masked URL, for API rows and `summary.json` `path`.
 *
 * @param maskedUrl - A URL that already went through {@link maskUrl}.
 * @returns The URL's pathname, or the text before `?` when it does not parse as a URL.
 *
 * @example
 * ```js
 * urlPath('http://127.0.0.1:3000/data.json?id=5'); // '/data.json'
 * ```
 */
export function urlPath(maskedUrl) {
  try {
    return new URL(maskedUrl).pathname;
  } catch {
    return splitUrl(maskedUrl).base;
  }
}
