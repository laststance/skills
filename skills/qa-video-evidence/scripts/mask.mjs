/**
 * Pure URL masking for qa-video-evidence.
 *
 * The CLI masks every request URL as it drains the browser queue, before the
 * URL reaches `timeline.jsonl`. The HUD and `summary.json` only ever see the
 * masked form. No I/O, no clock.
 */

/** Query keys whose value is always replaced with `***`. */
const SECRET_KEY = /token|secret|signature|sig|credential|password|passwd|auth|session|cookie|key|code|^x-amz-|^x-goog-/i;

/** Values longer than this many characters are replaced with `***`. */
const MAX_VALUE_LENGTH = 40;

/** How many `key=value` lines one API row shows before `ほか N 項目`. */
const MAX_PARAM_LINES = 3;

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

/**
 * Split a URL into the part before `?`, and the query pairs, dropping any
 * fragment (fragments are never sent to the server, and OAuth puts tokens there).
 *
 * @param url - Any URL string, absolute or not.
 * @returns `base` (scheme, host, path) and `pairs` (raw `k=v` strings, empty ones dropped).
 */
function splitUrl(url) {
  const withoutFragment = url.split('#', 1)[0];
  const queryAt = withoutFragment.indexOf('?');
  // No `?` means no query to mask.
  if (queryAt === -1) return { base: withoutFragment, pairs: [] };
  const pairs = withoutFragment.slice(queryAt + 1).split('&').filter((pair) => pair !== '');
  return { base: withoutFragment.slice(0, queryAt), pairs };
}

/**
 * Mask one raw query pair by the key and length rules.
 *
 * @param pair - Raw `key=value` text.
 * @returns `key=***` when the key looks secret or the decoded value is longer
 *   than 40 characters, else `pair` unchanged.
 */
function maskPair(pair) {
  const eq = pair.indexOf('=');
  const key = eq === -1 ? pair : pair.slice(0, eq);
  const value = eq === -1 ? '' : pair.slice(eq + 1);
  const secret = SECRET_KEY.test(decodeComponent(key)) || decodeComponent(value).length > MAX_VALUE_LENGTH;
  return secret ? `${key}=***` : pair;
}

/**
 * Mask the query string and userinfo password of a request URL.
 *
 * Called by the CLI's drain on every `request` event, so `timeline.jsonl`
 * and `summary.json` never hold an unmasked value. Keeps the original
 * encoding of pairs it does not mask. Drops the fragment.
 *
 * @param url - Request URL as Playwright reports it.
 * @returns The masked URL.
 *
 * @example
 * ```js
 * maskUrl('http://127.0.0.1/data.json?token=abc123&id=5');
 * // 'http://127.0.0.1/data.json?token=***&id=5'
 * ```
 */
export function maskUrl(url) {
  const { base, pairs } = splitUrl(url);
  // `scheme://user:password@host` keeps the user and hides the password.
  const safeBase = base.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/@?#:]*):[^/@?#]*@/i, '$1:***@');
  return pairs.length === 0 ? safeBase : `${safeBase}?${pairs.map(maskPair).join('&')}`;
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
