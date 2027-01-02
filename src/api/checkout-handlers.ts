/**
 * The server calls behind paying and signing in: those the secure pages make (src/secure), and the public status and config routes as plain
 * `Request -> Response` functions (the route handlers in src/app/lsb/checkout* are thin). They are the trust boundary between a visitor
 * and the API's checkout:
 *   - the tenant is the HOST the request came in on (the proxy passes it); nothing in the body or the query names one
 *   - the visitor's IP comes only from the operator's trusted header (src/api/forms.ts)
 *   - the renderer key goes server to server and is never sent to, or logged for, the browser
 *   - only the documented fields are forwarded, and only documented answers come back (src/api/checkout.ts)
 *   - never cached, never logged with visitor data: no body, no buyer field, no reference is ever written to a log
 */
import { apiBase, rendererKey, sourceMode } from "./config";
import { peekHost } from "./client";
import { mapAccount, mapConsume, mapDone, mapLinkRequest, mapPeek, mapSaved } from "./account";
import { CHECKOUT_COPY, cleanCheckoutRequest, mapCheckoutConfig, mapCheckoutCreate, mapCheckoutQuote, mapCheckoutReturn, mapOrderTrack, UNAVAILABLE, type Reply } from "./checkout";
import { clientIp } from "./forms";
import { checkoutLimits } from "./rate-limit";
import { isReference } from "@/parts/pay";

const CREATE_TIMEOUT_MS = 20_000; // the API calls Paystack inside this request
const STATUS_TIMEOUT_MS = 12_000; // and verifies with Paystack inside this one
const CONFIG_TIMEOUT_MS = 6_000;
const QUOTE_TIMEOUT_MS = 8_000;
const TRACK_TIMEOUT_MS = 8_000;
const ACCOUNT_TIMEOUT_MS = 8_000;
const CONFIG_TTL_MS = 60_000; // the API says `max-age=60`; one answer per host per minute, whatever the visitors do

/** Headers of every answer: never cached, never indexed, and the page that asked is never named to anyone (the reference is in its URL). */
const HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; frame-ancestors 'none'", "x-content-type-options": "nosniff" };

const reply = (r: Reply, cacheControl?: string) => Response.json(r.body, { status: r.status, headers: { ...HEADERS, ...(cacheControl ? { "cache-control": cacheControl } : {}), ...(r.retryAfter ? { "retry-after": r.retryAfter } : {}) } });

/** The one answer that may be kept: the config is the same for every visitor of a host, and the API itself says `max-age=60`. */
const CONFIG_CACHE = "public, max-age=60";
const err = (status: number, code: string, message: string, retryAfter?: string) => reply({ status, body: { error: { code, message } }, retryAfter });

type Ready = { siteHost: string; ip: string };
type Limit = "create" | "quote" | "status" | "config" | "signin" | "account";

/** The visitor's address (from the operator's trusted header), or the answer that stops the request. Shared with the secure pages. */
export function visitor(req: Request, host: string, limit: Limit): { ip: string } | { stop: Reply } {
  const stop = (status: number, code: string, message: string, retryAfter?: string) => ({ stop: { status, body: { error: { code, message } }, retryAfter } });
  const ip = clientIp(req.headers);
  if (!ip.ok) {
    console.error(`checkout: refusing (${ip.reason})`); // names a header, never a value
    return ip.status === 503 ? stop(503, "checkout_unavailable", UNAVAILABLE, "60") : stop(400, "invalid_request", "We could not send that. Please try again.");
  }
  const hit = checkoutLimits()[limit].hit(`${host}|${ip.ip}`);
  if (!hit.ok) return stop(429, "rate_limited", CHECKOUT_COPY.rate_limited, String(hit.retryAfterSeconds));
  return { ip: ip.ip };
}

/** Everything both calls check first. A Response means "stop, this is the answer". */
async function prepare(req: Request, host: string, limit: Limit): Promise<Ready | Response> {
  const who = visitor(req, host, limit);
  if ("stop" in who) return reply(who.stop);
  if (sourceMode() === "disk") return err(503, "checkout_unavailable", "Paying needs the live API; none is configured.", "60");
  let gate;
  try {
    gate = await peekHost(host);
  } catch {
    return err(503, "checkout_unavailable", UNAVAILABLE, "60");
  }
  // Only a live bundle site takes payments: no spec site, no draft, no suspended or unpublished site.
  if (gate.kind !== "published" || gate.format !== "bundle") return err(404, "shop_not_found", "This shop is not available.");
  return { siteHost: host, ip: who.ip };
}

const upstream = (host: string, path: string, ip: string) => ({
  url: `${apiBase()}/public/sites/${encodeURIComponent(host)}/${path}`,
  headers: { accept: "application/json", "x-renderer-key": rendererKey(), "x-luran-client-ip": ip },
});

const failed = (status: number, code: string, message: string, retryAfter: string): Reply => ({ status, body: { error: { code, message } }, retryAfter });

/** What a quote is asked about: ids and quantities, and the buyer's two choices. No detail of the buyer. */
export type QuoteRequest = { items: { offering_id: string; qty: number }[]; delivery?: string; discount_code?: string };

/**
 * `cleanCheckoutRequest`'s cart, the buyer's delivery choice and code, and the total the buyer was shown: the API refuses a new order
 * that would cost anything else.
 */
export type CheckoutOrder = NonNullable<ReturnType<typeof cleanCheckoutRequest>> & { delivery?: string; discount_code?: string; expected_total_minor?: number; expected_currency?: string };

/** API `POST checkout/quote` for `host`: what this cart costs. Stores nothing. */
export async function sendQuote(host: string, ip: string, request: QuoteRequest): Promise<Reply> {
  const u = upstream(host, "checkout/quote", ip);
  let res: Response;
  try {
    res = await fetch(u.url, { method: "POST", cache: "no-store", signal: AbortSignal.timeout(QUOTE_TIMEOUT_MS), headers: { ...u.headers, "content-type": "application/json" }, body: JSON.stringify(request) });
  } catch {
    return failed(503, "quote_unavailable", CHECKOUT_COPY.quote_unavailable, "30");
  }
  const mapped = mapCheckoutQuote(res.status, await res.json().catch(() => null), res.headers.get("retry-after"));
  if (mapped.status >= 500) console.error(`checkout: quote answered ${res.status}`);
  return mapped;
}

/** API `POST checkout` for `host`, as the browser may see it. `key` is a checked Idempotency-Key; `session`, a signed-in buyer's. */
export async function sendCheckout(host: string, ip: string, cart: CheckoutOrder, key: string | null, session: string | null = null): Promise<Reply> {
  const u = upstream(host, "checkout", ip);
  let res: Response;
  try {
    res = await fetch(u.url, { method: "POST", cache: "no-store", signal: AbortSignal.timeout(CREATE_TIMEOUT_MS), headers: { ...u.headers, "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}), ...(session ? { "x-luran-session": session } : {}) }, body: JSON.stringify(cart) });
  } catch {
    return failed(503, "checkout_unavailable", UNAVAILABLE, "30");
  }
  const mapped = mapCheckoutCreate(res.status, await res.json().catch(() => null), res.headers.get("retry-after"));
  if (mapped.status >= 500) console.error(`checkout: create answered ${res.status}`);
  return mapped;
}

/** API `GET checkout/return` for one reference (the caller has checked its shape), as the browser may see it. */
export async function askReturn(host: string, ip: string, reference: string): Promise<Reply> {
  const u = upstream(host, `checkout/return?reference=${encodeURIComponent(reference)}`, ip);
  let res: Response;
  try {
    res = await fetch(u.url, { cache: "no-store", signal: AbortSignal.timeout(STATUS_TIMEOUT_MS), headers: u.headers });
  } catch {
    return failed(503, "status_unavailable", "We could not check your order just now.", "10");
  }
  const mapped = mapCheckoutReturn(res.status, await res.json().catch(() => null), res.headers.get("retry-after"));
  if (mapped.status >= 500) console.error(`checkout: status answered ${res.status}`);
  return mapped;
}

/**
 * API `POST orders/track` for a tracking token (the caller has checked its shape). The token travels in the body, never in an address,
 * and a redirect is refused so it cannot be sent on anywhere else.
 */
export async function askOrder(host: string, ip: string, token: string): Promise<Reply> {
  const u = upstream(host, "orders/track", ip);
  let res: Response;
  try {
    res = await fetch(u.url, { method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(TRACK_TIMEOUT_MS), headers: { ...u.headers, "content-type": "application/json" }, body: JSON.stringify({ token }) });
  } catch {
    return failed(503, "status_unavailable", "We could not check your order just now.", "10");
  }
  const mapped = mapOrderTrack(res.status, await res.json().catch(() => null), res.headers.get("retry-after"));
  if (mapped.status >= 500) console.error(`checkout: order answered ${res.status}`);
  return mapped;
}

// ---------------------------------------------------------------- buyer sign-in and the account (secure hosts only)

type AccountAsk = { method: "GET" | "POST" | "PUT"; path: string; body?: unknown; session?: string | null };

/**
 * One account call. An address and a token travel in the body and a session in a header, never in a URL (the API records URLs), and a
 * redirect is refused so none of them is sent on anywhere else.
 */
async function callAccount(host: string, ip: string, ask: AccountAsk, map: (status: number, body: unknown, retryAfter: string | null) => Reply): Promise<Reply> {
  const u = upstream(host, ask.path, ip);
  const headers = { ...u.headers, ...(ask.body === undefined ? {} : { "content-type": "application/json" }), ...(ask.session ? { "x-luran-session": ask.session } : {}) };
  let res: Response;
  try {
    res = await fetch(u.url, { method: ask.method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(ACCOUNT_TIMEOUT_MS), headers, ...(ask.body === undefined ? {} : { body: JSON.stringify(ask.body) }) });
  } catch {
    return failed(503, "unavailable", "We could not do that just now.", "30");
  }
  const mapped = map(res.status, await res.json().catch(() => null), res.headers.get("retry-after"));
  if (mapped.status >= 500) console.error(`sign-in: ${ask.path} answered ${res.status}`);
  return mapped;
}

export const askLink = (host: string, ip: string, email: string) => callAccount(host, ip, { method: "POST", path: "account/link", body: { email } }, mapLinkRequest);
export const askPeek = (host: string, ip: string, token: string) => callAccount(host, ip, { method: "POST", path: "account/link/peek", body: { token } }, mapPeek);
/** `session`: the one this browser already holds, which the API ends. */
export const askConsume = (host: string, ip: string, token: string, session: string | null) => callAccount(host, ip, { method: "POST", path: "account/link/consume", body: { token }, session }, mapConsume);
export const askAccount = (host: string, ip: string, session: string) => callAccount(host, ip, { method: "GET", path: "account", session }, mapAccount);
export const saveAccount = (host: string, ip: string, session: string, details: { name: string; phone: string; addresses: string[] }) => callAccount(host, ip, { method: "PUT", path: "account", body: details, session }, mapSaved);
export const askSignOut = (host: string, ip: string, session: string, everywhere: boolean) => callAccount(host, ip, { method: "POST", path: "account/sign-out", body: { everywhere }, session }, mapDone);
export const askDelete = (host: string, ip: string, session: string) => callAccount(host, ip, { method: "POST", path: "account/delete", body: {}, session }, mapDone);

/** GET /_luran/checkout/status?reference= */
export async function checkoutStatus(req: Request, host: string): Promise<Response> {
  const reference = new URL(req.url).searchParams.get("reference");
  if (!isReference(reference)) return err(404, "order_not_found", "No order with that reference.");
  const ready = await prepare(req, host, "status");
  if (ready instanceof Response) return ready;
  return reply(await askReturn(ready.siteHost, ready.ip, reference));
}

// One answer per host per minute, shared through globalThis like the limiters (separate route bundles, one Node process). Only a clean 200 is kept.
type ConfigBody = { enabled: boolean; checkout_url?: string; account_url?: string };
const cg = globalThis as unknown as { __lsCheckoutConfig?: Map<string, { at: number; body: ConfigBody }> };
const configCache = () => (cg.__lsCheckoutConfig ??= new Map());

/** GET /_luran/checkout/config: may this shop's page show a cart, and where does "Checkout" go? The part hides itself on an explicit `false`. */
export async function checkoutConfig(req: Request, host: string, now = Date.now()): Promise<Response> {
  const ready = await prepare(req, host, "config");
  if (ready instanceof Response) return ready;
  const cache = configCache();
  const hit = cache.get(host);
  if (hit && now - hit.at < CONFIG_TTL_MS) return reply({ status: 200, body: hit.body }, CONFIG_CACHE);
  const u = upstream(ready.siteHost, "checkout/config", ready.ip);
  let res: Response;
  try {
    res = await fetch(u.url, { cache: "no-store", signal: AbortSignal.timeout(CONFIG_TIMEOUT_MS), headers: u.headers });
  } catch {
    return err(503, "config_unavailable", "We could not check this shop just now.", "30");
  }
  const answer: unknown = await res.json().catch(() => null);
  const mapped = mapCheckoutConfig(res.status, answer, res.headers.get("retry-after"));
  if (mapped.status === 200) {
    // Keys are saved but there is no address we may send a buyer to: every cart of this shop disappears, so say why.
    if ((answer as { enabled?: unknown }).enabled === true && !(mapped.body as ConfigBody).enabled) console.error("checkout: config has no usable checkout_url");
    if (cache.size >= 1000) cache.delete(cache.keys().next().value!); // bounded: the oldest host goes first
    cache.delete(host);
    cache.set(host, { at: now, body: mapped.body as ConfigBody });
  } else if (mapped.status >= 500) console.error(`checkout: config answered ${res.status}`);
  return reply(mapped, mapped.status === 200 ? CONFIG_CACHE : undefined);
}

/** Test hook: forget the cached answers. */
export const resetConfigCache = () => configCache().clear();
