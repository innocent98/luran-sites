/**
 * Self-contained status pages (no React, no external assets) for hosts that are not serving a site.
 * Returned by the proxy with the REAL status code, which an ISR page cannot set (410/503).
 * No tenant content ever appears here; suspension reasons are never shown to visitors.
 */
export type StatusKind = "not_found" | "unpublished" | "suspended_abuse" | "suspended_paused" | "unavailable" | "needs_attention";

type Entry = { status: number; title: string; heading: string; body: string; retryAfter?: number };

const ENTRIES: Record<StatusKind, Entry> = {
  not_found: { status: 404, title: "No site here", heading: "There is no site at this address", body: "Check the address, or ask the owner for the right link." },
  unpublished: { status: 404, title: "Not live yet", heading: "This site is not live yet", body: "The owner has not published it. Please check back soon." },
  suspended_abuse: { status: 410, title: "Unavailable", heading: "This site is no longer available", body: "It has been taken down." },
  suspended_paused: { status: 503, title: "Temporarily unavailable", heading: "This site is temporarily unavailable", body: "It will be back soon. Please try again later.", retryAfter: 3600 },
  unavailable: { status: 503, title: "Temporarily unavailable", heading: "We could not load this site", body: "Please try again in a minute.", retryAfter: 60 },
  needs_attention: { status: 503, title: "Temporarily unavailable", heading: "This site needs attention", body: "The owner has been notified. Please try again later." },
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function statusResponse(kind: StatusKind): Response {
  const e = ENTRIES[kind];
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(e.title)}</title><style>html{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f5f2;color:#1b1c1f;padding:24px}@media(prefers-color-scheme:dark){body{background:#14151a;color:#ececf0}}main{max-width:30rem}h1{font-size:1.5rem;line-height:1.25;margin:0 0 .5rem}p{margin:0;color:inherit;opacity:.85}footer{margin-top:2rem;font-size:.85rem;opacity:.7}</style></head><body><main><h1>${esc(e.heading)}</h1><p>${esc(e.body)}</p><footer>Luran</footer></main></body></html>`;
  const headers: Record<string, string> = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex, nofollow",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  };
  if (e.retryAfter) headers["retry-after"] = String(e.retryAfter);
  return new Response(html, { status: e.status, headers });
}

export const STATUS_CODES: Record<StatusKind, number> = Object.fromEntries(Object.entries(ENTRIES).map(([k, v]) => [k, v.status])) as Record<StatusKind, number>;
