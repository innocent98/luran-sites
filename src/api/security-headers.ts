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
 */
export function tenantCsp(): string {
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
    "content-security-policy": process.env.NODE_ENV === "production" ? tenantCsp() : "frame-ancestors 'none'",
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
  };
}

/** A preview may be framed by the dashboard origins only; unset in production fails closed ('none'). */
export function previewHeaders(): Record<string, string> {
  const dev = process.env.NODE_ENV !== "production";
  const ancestors = (process.env.PREVIEW_FRAME_ANCESTORS ?? (dev ? "http://localhost:* http://*.localhost:*" : "")).trim() || "'none'";
  return {
    "content-security-policy": `frame-ancestors ${ancestors}`,
    "cache-control": "private, no-store",
    "x-robots-tag": "noindex, nofollow",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
}
