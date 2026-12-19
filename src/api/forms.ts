/**
 * Server side of form submission (docs/public-api.md section 4). Pure helpers used by the /_luran/forms route.
 */
import { isIP } from "node:net";

export type Hdrs = { get(name: string): string | null };

/**
 * The visitor's IP, taken from the ONE header our own edge sets or overwrites (RENDERER_CLIENT_IP_HEADER, default
 * `x-real-ip`; `x-forwarded-for` and `cf-connecting-ip` also work). Never from a header the browser can choose
 * freely. For a comma list (x-forwarded-for) the entry RENDERER_TRUSTED_PROXY_HOPS from the right is used (default 1:
 * the address our edge appended; anything to its left is client-supplied). Returns null when absent or not an IP.
 */
export function clientIp(h: Hdrs, env: Record<string, string | undefined> = process.env): string | null {
  const name = (env.RENDERER_CLIENT_IP_HEADER || "x-real-ip").trim().toLowerCase();
  const raw = h.get(name);
  if (raw) {
    const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
    const hops = Math.max(1, Math.min(10, Number(env.RENDERER_TRUSTED_PROXY_HOPS) || 1));
    let ip = parts[parts.length - hops];
    if (ip) {
      // "1.2.3.4:5678" and "[::1]:80" forms some proxies emit
      const v4port = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(ip);
      if (v4port) ip = v4port[1];
      const v6port = /^\[([0-9a-f:.]+)\](?::\d{1,5})?$/i.exec(ip);
      if (v6port) ip = v6port[1];
      if (isIP(ip)) return ip;
    }
    return null;
  }
  // Local development has no edge in front of it.
  return env.NODE_ENV !== "production" ? "127.0.0.1" : null;
}

/** A per-form-view key made by the browser; anything else is dropped (the API then falls back to its time bucket). */
export function idempotencyKey(raw: string | null): string | null {
  return raw && /^[A-Za-z0-9_-]{8,120}$/.test(raw) ? raw : null;
}

/** Same-origin check for the browser POST: a cross-site page must not be able to submit on a visitor's behalf. */
export function sameOrigin(h: Hdrs, host: string): boolean {
  const site = h.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = h.get("origin");
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase().replace(/:\d+$/, "") === host;
    } catch {
      return false;
    }
  }
  return Boolean(site); // no Origin: only trust a browser that said same-origin
}

export type FormReply = { status: number; body: unknown; retryAfter?: string };

const fail = (status: number, code: string, message: string, extra?: Partial<FormReply>): FormReply => ({ status, body: { error: { code, message } }, ...extra });

/**
 * Maps the API's answer to what the browser gets. Only documented shapes pass; anything else becomes a generic
 * error so an unexpected upstream body (a stack trace, another tenant's data) can never reach a visitor.
 */
export function mapUpstream(status: number, body: unknown, retryAfter: string | null): FormReply {
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const err = (o.error && typeof o.error === "object" ? o.error : {}) as Record<string, unknown>;
  const code = typeof err.code === "string" ? err.code : "";
  if (status === 202 && o.status === "received" && typeof o.message === "string") return { status: 202, body: { status: "received", message: o.message.slice(0, 300) } };
  if (status === 422 && code === "validation_failed") {
    const d = (err.details && typeof err.details === "object" ? err.details : {}) as Record<string, unknown>;
    const f = (d.fields && typeof d.fields === "object" ? d.fields : {}) as Record<string, unknown>;
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(f).slice(0, 40)) if (/^[a-z][a-z0-9_]{0,39}$/.test(k) && typeof v === "string" && /^[a-z_]{1,30}$/.test(v)) fields[k] = v;
    return { status: 422, body: { error: { code: "validation_failed", message: "Please check the highlighted fields.", details: { fields } } } };
  }
  if (status === 429 && code === "rate_limited") {
    const d = (err.details && typeof err.details === "object" ? err.details : {}) as Record<string, unknown>;
    const secs = Math.max(1, Math.min(86_400, Number(retryAfter) || Number(d.retryAfterSeconds) || 300));
    return { status: 429, retryAfter: String(secs), body: { error: { code: "rate_limited", message: "Too many submissions. Try again in a few minutes.", details: { retryAfterSeconds: secs } } } };
  }
  if (status === 404) return fail(404, "form_not_found", "This form is not available.");
  if (status === 413) return fail(413, "payload_too_large", "That is too much to send at once.");
  return fail(502, "form_unavailable", "We could not send that just now. Please try again in a minute.");
}
