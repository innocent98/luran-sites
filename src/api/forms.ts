/**
 * Server side of form submission (docs/public-api.md section 4). Pure helpers used by the /_luran/forms route.
 */
import { isIP } from "node:net";

export type Hdrs = { get(name: string): string | null };

export type ClientIp = { ok: true; ip: string } | { ok: false; status: 400 | 503; reason: string };

/**
 * The visitor's IP, taken ONLY from the header named by RENDERER_CLIENT_IP_HEADER, and only if it is a single valid
 * IPv4 or IPv6 address. The operator picks the header their edge sets and overwrites (examples: `cf-connecting-ip`
 * behind Cloudflare, `x-real-ip` behind our own nginx or Caddy). Nothing else is ever consulted: no
 * `x-forwarded-for` chain, no `x-luran-client-ip`, no socket address, unless the operator names that header.
 *
 *   production, env unset        503  the route refuses to run rather than guess (a proxy's socket address would put
 *                                     every visitor behind one rate-limit bucket; a client-chosen header would let
 *                                     a visitor dodge the limit)
 *   env set, header missing,
 *   a list ("a, b"), a port, or
 *   anything that is not one IP  400  the API is not called
 *   development / test, env unset      documented fallback: 127.0.0.1 (the local dev server has no edge and a route
 *                                      handler cannot see the socket; the visitor IS the loopback address)
 */
export function clientIp(h: Hdrs, env: Record<string, string | undefined> = process.env): ClientIp {
  const name = (env.RENDERER_CLIENT_IP_HEADER ?? "").trim().toLowerCase();
  if (!name) {
    if (env.NODE_ENV === "production") return { ok: false, status: 503, reason: "RENDERER_CLIENT_IP_HEADER is not set" };
    return { ok: true, ip: "127.0.0.1" };
  }
  if (!/^[a-z0-9-]{1,60}$/.test(name)) return { ok: false, status: 503, reason: "RENDERER_CLIENT_IP_HEADER is not a header name" };
  const raw = h.get(name)?.trim();
  if (!raw) return { ok: false, status: 400, reason: `header ${name} is missing` };
  if (!isIP(raw)) return { ok: false, status: 400, reason: `header ${name} is not a single IP address` };
  return { ok: true, ip: raw };
}

/** A per-form-view key made by the browser; anything else is dropped (the API then falls back to its time bucket). */
export function idempotencyKey(raw: string | null): string | null {
  return raw && /^[A-Za-z0-9_-]{8,120}$/.test(raw) ? raw : null;
}

const isDevHost = (h: string) => h === "localhost" || h === "127.0.0.1" || h.endsWith(".localhost") || h.endsWith(".test");

/** Same-origin check for the browser POST: a cross-site page must not be able to submit on a visitor's behalf. */
export function sameOrigin(h: Hdrs, host: string): boolean {
  const site = h.get("sec-fetch-site");
  if (site && site !== "same-origin") return false;
  const origin = h.get("origin");
  if (origin) {
    try {
      const o = new URL(origin);
      if (o.hostname.toLowerCase() !== host) return false;
      // The scheme counts too: a page on http:// is not this https:// site. Development hosts (localhost, *.localhost, *.test, 127.0.0.1)
      // may use http and any port; every other host must be https on its default port (the URL parser drops :443).
      if (isDevHost(host)) return o.protocol === "https:" || o.protocol === "http:";
      return o.protocol === "https:" && o.port === "";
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

/**
 * Reads a request body but never holds more than `max` bytes: a declared Content-Length over the cap is refused
 * without reading, and a stream (chunked, or a lying Content-Length) is cancelled the moment it passes the cap.
 * Returns null when over the cap.
 */
export async function readCapped(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
