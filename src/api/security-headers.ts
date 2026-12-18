/** Response headers the proxy adds to tenant pages. The trust boundary for framing lives here. */
export function tenantHeaders(): Record<string, string> {
  return {
    "content-security-policy": "frame-ancestors 'none'",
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
