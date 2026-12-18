/**
 * URL rules of the contract, as REGEX SOURCE STRINGS.
 *
 * Why strings: the same text is used (1) by zod in `schema.ts`, (2) by the render-time guard in
 * `src/blocks/lib/url-guard.ts`, and (3) is exported verbatim as JSON Schema `pattern`, which the
 * Python backend uses unchanged. A refine() callback would be silently dropped by the export.
 *
 * Portability rules (so JavaScript and Python agree byte for byte):
 *  - No flags: case-insensitive schemes are written as `[Hh][Tt][Tt][Pp][Ss]`.
 *  - End of string is `(?![\s\S])`, not `$`: Python's `$` also matches before a trailing "\n",
 *    which would let "https://a.com\n" through.
 *  - "URL character" is an explicit class instead of `\S`: JS and Python disagree about which
 *    code points are whitespace (e.g. U+001C..U+001F). We reject ASCII controls, DEL, C1
 *    controls, space, and the Unicode separators below. Everything else is allowed.
 *
 * Allowed hrefs:   https URL | /relative path (not //host, no backslash) | #anchor | mailto: | tel:
 * Allowed images:  https URL | /relative path
 * Never allowed:   javascript:, data:, vbscript:, file:, http:, protocol-relative, whitespace/control chars.
 */

/** One character that may appear inside a URL. */
const C = "[^\\x00-\\x20\\x7f-\\x9f\\u00a0\\u1680\\u2000-\\u200b\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]";
/** Same, minus backslash: relative paths must not contain one (`/\evil.example` trick). */
const CNB = "[^\\x00-\\x20\\x5c\\x7f-\\x9f\\u00a0\\u1680\\u2000-\\u200b\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]";
const END = "(?![\\s\\S])";

const HTTPS = `[Hh][Tt][Tt][Pp][Ss]://${C}+`;
const RELATIVE = `/(?!/)${CNB}*`;
const ANCHOR = "#[A-Za-z0-9_-]+";
const MAILTO = `[Mm][Aa][Ii][Ll][Tt][Oo]:${C}+`;
const TEL = "tel:\\+?[0-9 ()-]{5,24}";

/** Pattern (as a string) for `SafeUrl`. */
export const SAFE_URL_PATTERN = `^(?:${HTTPS}|${RELATIVE}|${ANCHOR}|${MAILTO}|${TEL})${END}`;
/** Pattern (as a string) for `SafeImageSrc`. */
export const SAFE_IMAGE_PATTERN = `^(?:${HTTPS}|${RELATIVE})${END}`;
export const URL_MAX_LENGTH = 1000;

export const SAFE_URL_RE = new RegExp(SAFE_URL_PATTERN);
export const SAFE_IMAGE_RE = new RegExp(SAFE_IMAGE_PATTERN);
