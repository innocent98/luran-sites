/**
 * Render-time URL guard: defence in depth. The SiteSpec schema already validates every URL,
 * but specs also arrive by postMessage (preview) and from disk, so the renderer re-checks
 * each href/src with the SAME allowlist before it reaches the DOM. Anything that fails is
 * dropped (the caller renders no link / no image), never "fixed up".
 *
 * Allowed hrefs: https URL, /relative path, #anchor, mailto:, tel:.
 * Allowed image srcs: https URL or /relative path.
 * Never: javascript:, data:, http:, protocol-relative (//host), backslash tricks, whitespace.
 */
import { SAFE_IMAGE_RE, SAFE_URL_RE } from "../../spec/url-rules";

// The SAME rules the schema uses (src/spec/url-rules.ts): one definition, no drift.
const HREF_PATTERNS = [SAFE_URL_RE];
const IMG_PATTERNS = [SAFE_IMAGE_RE];

// Control characters and unicode line separators are never legitimate in a URL.
const BAD_CHARS = /[\u0000-\u001f\u007f\u2028\u2029]/;

function ok(value: unknown, patterns: RegExp[], max = 1000): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > max) return null;
  if (BAD_CHARS.test(value)) return null;
  return patterns.some((p) => p.test(value)) ? value : null;
}

/** Returns the href if it is allowed, else null. */
export function safeHref(value: unknown): string | null {
  return ok(value, HREF_PATTERNS);
}

/** Returns the image src if it is allowed, else null. */
export function safeImageSrc(value: unknown): string | null {
  return ok(value, IMG_PATTERNS);
}

/** True for absolute https links, i.e. links that leave the site. */
export function isExternalHref(href: string): boolean {
  return /^https:\/\//i.test(href);
}

/** Digits only, 8 to 15 long (international format, no plus). */
export function safeWhatsappNumber(value: unknown): string | null {
  return typeof value === "string" && /^[0-9]{8,15}$/.test(value) ? value : null;
}

/** `tel:` URL from a human phone string, or null when it does not look like a phone number. */
export function telHref(phone: unknown): string | null {
  if (typeof phone !== "string") return null;
  const cleaned = phone.replace(/[^0-9+]/g, "");
  if (!/^\+?[0-9]{5,20}$/.test(cleaned)) return null;
  return safeHref(`tel:${cleaned}`);
}
