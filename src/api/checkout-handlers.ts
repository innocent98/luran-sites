/**
 * The two server calls behind paying, as plain `Request -> Response` functions (the route handlers in src/app/lsb/checkout* are thin).
 * They are the trust boundary between a visitor and the API's checkout:
 *   - the tenant is the HOST the request came in on (the proxy passes it); nothing in the body or the query names one
 *   - same-origin only, JSON only, at most 16 KiB; the visitor's IP comes only from the operator's trusted header (src/api/forms.ts)
 *   - the renderer key goes server to server and is never sent to, or logged for, the browser
 *   - only the documented fields are forwarded, and only documented answers come back (src/api/checkout.ts)
 *   - never cached, never logged with visitor data: no body, no buyer field, no reference is ever written to a log
 */
import { apiBase, rendererKey, sourceMode } from "./config";
import { peekHost } from "./client";
import { cleanCheckoutRequest, idempotencyHeader, mapCheckoutConfig, mapCheckoutCreate, mapCheckoutReturn, UNAVAILABLE, type Reply } from "./checkout";
import { clientIp, readCapped, sameOrigin } from "./forms";
import { checkoutLimits } from "./rate-limit";
import { isReference } from "@/parts/pay";

const MAX_BYTES = 16 * 1024;
const CREATE_TIMEOUT_MS = 20_000; // the API calls Paystack inside this request
const STATUS_TIMEOUT_MS = 12_000; // and verifies with Paystack inside this one
const CONFIG_TIMEOUT_MS = 6_000;
const CONFIG_TTL_MS = 60_000; // the API says `max-age=60`; one answer per host per minute, whatever the visitors do

/** Headers of every answer: never cached, never indexed, and the page that asked is never named to anyone (the reference is in its URL). */
const HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; frame-ancestors 'none'", "x-content-type-options": "nosniff" };

const reply = (r: Reply, cacheControl?: string) => Response.json(r.body, { status: r.status, headers: { ...HEADERS, ...(cacheControl ? { "cache-control": cacheControl } : {}), ...(r.retryAfter ? { "retry-after": r.retryAfter } : {}) } });

/** The one answer that may be kept: `{ enabled }` is the same for every visitor of a host, and the API itself says `max-age=60`. */
const CONFIG_CACHE = "public, max-age=60";
const err = (status: number, code: string, message: string, retryAfter?: string) => reply({ status, body: { error: { code, message } }, retryAfter });

type Ready = { siteHost: string; ip: string };

/** Everything both calls check first. A Response means "stop, this is the answer". */
async function prepare(req: Request, host: string, limit: "create" | "status" | "config"): Promise<Ready | Response> {
  const ip = clientIp(req.headers);
  if (!ip.ok) {
    console.error(`checkout: refusing (${ip.reason})`); // names a header, never a value
    return ip.status === 503 ? err(503, "checkout_unavailable", UNAVAILABLE, "60") : err(400, "invalid_request", "We could not send that. Please try again.");
  }
  const hit = checkoutLimits()[limit].hit(`${host}|${ip.ip}`);
  if (!hit.ok) return err(429, "rate_limited", "Too many attempts. Try again in a minute.", String(hit.retryAfterSeconds));
  if (sourceMode() === "disk") return err(503, "checkout_unavailable", "Paying needs the live API; none is configured.", "60");
  let gate;
  try {
    gate = await peekHost(host);
  } catch {
    return err(503, "checkout_unavailable", UNAVAILABLE, "60");
  }
  // Only a live bundle site takes payments: no spec site, no draft, no suspended or unpublished site.
  if (gate.kind !== "published" || gate.format !== "bundle") return err(404, "shop_not_found", "This shop is not available.");
  return { siteHost: host, ip: ip.ip };
}

const upstream = (host: string, path: string, ip: string) => ({
  url: `${apiBase()}/public/sites/${encodeURIComponent(host)}/${path}`,
  headers: { accept: "application/json", "x-renderer-key": rendererKey(), "x-luran-client-ip": ip },
});

/** POST /_luran/checkout */
export async function createCheckout(req: Request, host: string): Promise<Response> {
  if (!sameOrigin(req.headers, host)) return err(403, "forbidden", "This request is not allowed.");
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return err(415, "unsupported_media_type", "Send application/json.");
  const text = await readCapped(req, MAX_BYTES);
  if (text === null) return err(413, "payload_too_large", "That is too much to send at once.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const clean = cleanCheckoutRequest(body);
  if (!clean) return err(422, "invalid_cart", "We could not read your cart. Please reload the page and try again.");

  const ready = await prepare(req, host, "create");
  if (ready instanceof Response) return ready;
  const u = upstream(ready.siteHost, "checkout", ready.ip);
  const key = idempotencyHeader(req.headers.get("idempotency-key")); // the part's own per-cart key; a malformed one is dropped, never forwarded
  let res: Response;
  try {
    res = await fetch(u.url, { method: "POST", cache: "no-store", signal: AbortSignal.timeout(CREATE_TIMEOUT_MS), headers: { ...u.headers, "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) }, body: JSON.stringify(clean) });
  } catch {
    return err(503, "checkout_unavailable", UNAVAILABLE, "30");
  }
  const mapped = mapCheckoutCreate(res.status, await res.json().catch(() => null), res.headers.get("retry-after"));
  if (mapped.status >= 500) console.error(`checkout: create answered ${res.status}`);
  return reply(mapped);
}

/** GET /_luran/checkout/status?reference= */
export async function checkoutStatus(req: Request, host: string): Promise<Response> {
  const reference = new URL(req.url).searchParams.get("reference");
  if (!isReference(reference)) return err(404, "order_not_found", "No order with that reference.");
  const ready = await prepare(req, host, "status");
  if (ready instanceof Response) return ready;
  const u = upstream(ready.siteHost, `checkout/return?reference=${encodeURIComponent(reference)}`, ready.ip);
  let res: Response;
  try {
    res = await fetch(u.url, { cache: "no-store", signal: AbortSignal.timeout(STATUS_TIMEOUT_MS), headers: u.headers });
  } catch {
    return err(503, "status_unavailable", "We could not check your order just now.", "10");
  }
  const mapped = mapCheckoutReturn(res.status, await res.json().catch(() => null), res.headers.get("retry-after"));
  if (mapped.status >= 500) console.error(`checkout: status answered ${res.status}`);
  return reply(mapped);
}

// One answer per host per minute, shared through globalThis like the limiters (separate route bundles, one Node process). Only a clean 200 is kept.
const cg = globalThis as unknown as { __lsCheckoutConfig?: Map<string, { at: number; enabled: boolean }> };
const configCache = () => (cg.__lsCheckoutConfig ??= new Map());

/** GET /_luran/checkout/config: may this shop's page show a cart? `{ enabled }` only; the part hides itself on an explicit `false`. */
export async function checkoutConfig(req: Request, host: string, now = Date.now()): Promise<Response> {
  const ready = await prepare(req, host, "config");
  if (ready instanceof Response) return ready;
  const cache = configCache();
  const hit = cache.get(host);
  if (hit && now - hit.at < CONFIG_TTL_MS) return reply({ status: 200, body: { enabled: hit.enabled } }, CONFIG_CACHE);
  const u = upstream(ready.siteHost, "checkout/config", ready.ip);
  let res: Response;
  try {
    res = await fetch(u.url, { cache: "no-store", signal: AbortSignal.timeout(CONFIG_TIMEOUT_MS), headers: u.headers });
  } catch {
    return err(503, "config_unavailable", "We could not check this shop just now.", "30");
  }
  const mapped = mapCheckoutConfig(res.status, await res.json().catch(() => null), res.headers.get("retry-after"));
  if (mapped.status === 200) {
    if (cache.size >= 1000) cache.delete(cache.keys().next().value!); // bounded: the oldest host goes first
    cache.delete(host);
    cache.set(host, { at: now, enabled: (mapped.body as { enabled: boolean }).enabled });
  } else if (mapped.status >= 500) console.error(`checkout: config answered ${res.status}`);
  return reply(mapped, mapped.status === 200 ? CONFIG_CACHE : undefined);
}

/** Test hook: forget the cached answers. */
export const resetConfigCache = () => configCache().clear();
