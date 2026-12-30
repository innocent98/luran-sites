/**
 * Content-Security-Policy for tenant pages.
 *
 * Strict where it can be: nothing loads from a third party except the Luran chat widget (its CDN, API and chat app),
 * no plugins, no <base>, forms only to self, no framing. `script-src` keeps 'unsafe-inline' because Next streams its
 * flight data as inline scripts and ISR pages are built once, so a per-request nonce is impossible; going nonce-only
 * would mean giving up ISR. The injection surface is instead closed at the source: no dangerouslySetInnerHTML, every
 * URL re-guarded, every spec validated (docs/sop/renderer-seo-csp.md).
 *
 * Widget origins: LURAN_WIDGET_ORIGINS (space separated), default the production Luran hosts.
 *
 * This is the CSP of SPEC sites (the old renderer). Bundle sites use tenantCsp() below. specTenantCsp goes with the
 * spec renderer when stream S8 removes it.
 */
export function specTenantCsp(): string {
  const widget = (process.env.LURAN_WIDGET_ORIGINS ?? "https://cdn.luranai.com https://api.luranai.com https://chat.luranai.com").trim();
  const cdn = widget.split(/\s+/).filter((o) => /^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(o));
  const j = (...a: string[]) => a.filter(Boolean).join(" ");
  return [
    "default-src 'self'",
    `script-src ${j("'self'", "'unsafe-inline'", ...cdn)}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' https:",
    "font-src 'self'",
    `connect-src ${j("'self'", ...cdn)}`,
    `frame-src ${j(...cdn) || "'none'"}`,
    "media-src 'self' https:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(process.env.SITES_INSECURE_ORIGIN === "1" ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
}

/** Response headers the proxy adds to tenant pages. The trust boundary for framing lives here. */
export function tenantHeaders(): Record<string, string> {
  return {
    "content-security-policy": process.env.NODE_ENV === "production" ? specTenantCsp() : "frame-ancestors 'none'",
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
}

const HTTPS_ORIGIN = "https://[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\\d{1,5})?";
const HTTPS_LIST = new RegExp(`^${HTTPS_ORIGIN}(?: ${HTTPS_ORIGIN})*$`);
const LOOPBACK_LIST = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?: http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)*$/;

/**
 * A list of https origins separated by single spaces: no path, wildcard, quote, semicolon, comma or newline. Outside production a
 * list of loopback http origins is also fine (a local dashboard). Anything else would let an env typo or injection change the policy.
 */
export function isFrameAncestorList(v: string, production = process.env.NODE_ENV === "production"): boolean {
  return HTTPS_LIST.test(v) || (!production && LOOPBACK_LIST.test(v));
}

/** The origins that may frame a preview: PREVIEW_FRAME_ANCESTORS when it is a valid list, else 'none' (fails closed). Unset in dev: localhost. */
export function previewFrameAncestors(env: Record<string, string | undefined> = process.env): string {
  const raw = env.PREVIEW_FRAME_ANCESTORS;
  if (raw === undefined) return env.NODE_ENV !== "production" ? "http://localhost:* http://*.localhost:*" : "'none'";
  const v = raw.trim();
  return v && isFrameAncestorList(v, env.NODE_ENV === "production") ? v : "'none'";
}

/** A preview may be framed by the dashboard origins only; unset or invalid in production fails closed ('none'). */
export function previewHeaders(): Record<string, string> {
  return {
    "content-security-policy": `frame-ancestors ${previewFrameAncestors()}`,
    "cache-control": "private, no-store",
    "x-robots-tag": "noindex, nofollow",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
}

/**
 * The ONE extra origin a bundle page may frame: the Luran chat app, from the LURAN_WIDGET_CHAT_ORIGIN environment variable only
 * (never from tenant data or a bundle). Exactly `https://host[:port]`: no path, no wildcard, no other scheme. null when unset or invalid.
 */
export function widgetChatOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const v = (env.LURAN_WIDGET_CHAT_ORIGIN ?? "").trim();
  return /^https:\/\/[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\d{1,5})?$/.test(v) ? v : null;
}

/**
 * Content-Security-Policy of BUNDLE sites (plan S2 T3, design 5.5). The page is raw HTML with no inline script, so
 * script-src is 'self': the tenant's site.<hash>.js and the pinned parts.<hash>.js are same-origin files. connect-src
 * 'self' means tenant code can only call this site's own /_luran/* endpoints. `style-src` keeps 'unsafe-inline' for
 * style="" attributes and Google Fonts; the stylesheet link itself is same-origin.
 *
 * The only third-party frames are the two video players (YouTube's and Vimeo's) and Google Maps; the API's scan allows the same three.
 *
 * The one addition to the pinned string is the Luran chat widget's own origin in frame-src, taken from
 * LURAN_WIDGET_CHAT_ORIGIN (one https origin, nothing else is accepted). Unset, the string is exactly the pinned one.
 */
export function tenantCsp(frameAncestors = "'none'"): string {
  const chatOrigin = widgetChatOrigin() ?? "";
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' https://res.cloudinary.com https://images.unsplash.com data:",
    "connect-src 'self'",
    "form-action 'self'",
    `frame-src https://www.youtube-nocookie.com https://player.vimeo.com/video/ https://www.google.com/maps/${chatOrigin ? ` ${chatOrigin}` : ""}`,
    "base-uri 'none'",
    "object-src 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
}

/** Response headers for a published bundle page. The CSP is sent in every environment (this path is new, nothing to protect from regressions). */
export function bundleHeaders(): Record<string, string> {
  return {
    "content-security-policy": tenantCsp(),
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
}

/** A bundle preview: the same CSP, but the dashboard origins may frame it. No X-Frame-Options (it would forbid exactly that). */
export function bundlePreviewHeaders(): Record<string, string> {
  const base = previewHeaders();
  const ancestors = base["content-security-policy"].replace(/^frame-ancestors /, "");
  return { ...base, "content-security-policy": tenantCsp(ancestors) };
}

/**
 * The checkout return page. The order reference is in its URL, so it must not travel on: `Referrer-Policy: no-referrer` (also covers every
 * request the page makes, fonts included), nothing cacheable by anyone, nothing indexed. The CSP is the bundle's, unchanged.
 */
export function checkoutReturnHeaders(): Record<string, string> {
  return { ...bundleHeaders(), "referrer-policy": "no-referrer", "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" };
}
