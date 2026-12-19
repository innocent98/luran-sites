/**
 * Two cheap checks on a preview credential that sit next to the signature check (docs/public-api.md section 6).
 *
 * 1. `framedOrUnknown`: the draft is only ever meant to be shown inside the dashboard's iframe. Every current browser
 *    labels each request with `Sec-Fetch-Dest` (`iframe` for an iframe navigation, `document` for a tab, `empty` for
 *    fetch/XHR), and page script cannot forge it. So a leaked preview link pasted into an address bar, opened as a
 *    link, or fetched from a page is refused. It is NOT a defence against a script that sets the header by hand
 *    (curl): only the signature, the short life and `PREVIEW_SINGLE_USE` stop that. A request with no such header
 *    (old browsers, tests, curl) is not refused: the check is "where the browser says it is, it must say iframe".
 *
 * 1b. `qaWorker`: the ONE exception to 1, for the QA worker (docs/qa/service.md). The worker loads the draft as a
 *    top-level document in headless Chromium (`Sec-Fetch-Dest: document`), which check 1 refuses by design, and the
 *    browser's own header cannot be changed by the worker. So the worker proves who it is with a shared secret
 *    (`X-Luran-Qa`, compared in constant time with `QA_RENDER_SECRET`, a comma list so the secret can be rotated by
 *    overlap). The exception is narrow: it only lifts the iframe requirement. The request still needs a valid signed
 *    preview token (or the cookie it earns) for THIS site, so the secret alone shows nothing. Unset, or shorter than
 *    24 characters (a typo, a placeholder), the exception is off. The edge should also drop this header from every
 *    request that does not come from the worker's address (defence in depth, docs/qa/service.md).
 *
 * 2. `claimPreviewJti`: optional single use (`PREVIEW_SINGLE_USE=1`, default off). The first exchange of a token for the
 *    preview cookie claims its `jti`; a second exchange of the same token is refused (no cookie, the normal page).
 *    Reloads are unaffected, because they carry the COOKIE, which is checked by signature and life only and never
 *    claims anything. Memory is per process: with several renderer replicas a replay can land on another one, so it
 *    is a seatbelt for one replica, not a guarantee. Why it is off by default: docs/sop/renderer-preview-hardening.md.
 */

import { createHash, timingSafeEqual } from "node:crypto";

/** `Sec-Fetch-Dest` must be `iframe` when the browser sends it; absent means "cannot tell" and is let through. */
export function framedOrUnknown(headers: Headers): boolean {
  const dest = headers.get("sec-fetch-dest");
  return dest === null || dest.trim().toLowerCase() === "iframe";
}

export const QA_HEADER = "x-luran-qa";
const MIN_QA_SECRET = 24;

/** True when the request carries the QA worker's secret. Compares against every configured secret, never early. */
export function qaWorker(headers: Headers, configured: string | undefined = process.env.QA_RENDER_SECRET): boolean {
  const given = headers.get(QA_HEADER);
  if (!given || !configured) return false;
  const a = createHash("sha256").update(given).digest();
  let ok = false;
  for (const secret of configured.split(",").map((x) => x.trim()).filter((x) => x.length >= MIN_QA_SECRET)) {
    ok = timingSafeEqual(a, createHash("sha256").update(secret).digest()) || ok;
  }
  return ok;
}

/** May this request redeem or use a preview credential: from an iframe (or a browser that does not say), or the QA worker. */
export const previewContextOk = (headers: Headers): boolean => framedOrUnknown(headers) || qaWorker(headers);

export const singleUseEnabled = (): boolean => process.env.PREVIEW_SINGLE_USE === "1";

const MAX_TRACKED = 5000;
/** jti -> token expiry (epoch seconds). A Map keeps insertion order, so the oldest entry is the first key. */
const seen = new Map<string, number>();

/**
 * True when this is the first time `jti` is seen (and it is now remembered until `exp`); false for a replay.
 * Entries past their expiry are dropped as new ones arrive; at the cap the oldest entry is dropped (a token minted
 * 5000 previews ago has long expired: mints are rate limited and a token lives at most 30 minutes).
 */
export function claimPreviewJti(jti: string, exp: number, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  for (const [id, until] of seen) {
    if (until > nowSeconds) break; // not strictly sorted by expiry, but nearly: stop at the first live one
    seen.delete(id);
  }
  if (seen.has(jti)) return false;
  while (seen.size >= MAX_TRACKED) seen.delete(seen.keys().next().value as string);
  seen.set(jti, exp);
  return true;
}

/** Test hook. */
export function resetPreviewJtis(): void {
  seen.clear();
}
