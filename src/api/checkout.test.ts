// Run: npx tsx --test src/api/checkout.test.ts
// The server side of paying: the answers the browser may see, the calls behind the secure pages, the public routes that remain, and no
// buyer data in any log.
// The API is the local mock (src/api/mock-server.ts) shaped like docs/fe-integration-guide-site-payments.md; Paystack is never involved.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { CHECKOUT_COPY, cleanCheckoutRequest, mapCheckoutConfig, mapCheckoutCreate, mapCheckoutQuote, mapCheckoutReturn } from "./checkout";
import { createLimiter } from "./rate-limit";
import type { Reply } from "./checkout";
import { createMockApi } from "./mock-server";

// ---------------------------------------------------------------- pure mapping
test("cleanCheckoutRequest keeps only documented fields: no price, no tenant, no extra keys", () => {
  const c = cleanCheckoutRequest({
    tenant_id: "other-shop",
    total: 1,
    items: [{ offering_id: "o1", qty: 2, price: 1, unit_amount_minor: 1, currency: "NGN" }],
    buyer: { name: " Ada ", phone: "0801", email: "a@b.test", address: "", note: "hi", is_admin: true },
  });
  assert.deepEqual(c, { items: [{ offering_id: "o1", qty: 2 }], buyer: { name: "Ada", phone: "0801", email: "a@b.test", note: "hi" } });
});

test("cleanCheckoutRequest: what is not a cart is refused; a 41st line is kept so the API can refuse it", () => {
  for (const bad of [null, "x", [], {}, { items: [] }, { items: "x", buyer: {} }, { items: [{ offering_id: "o", qty: 1.5 }], buyer: {} }, { items: [{ offering_id: "o", qty: "2" }], buyer: {} }, { items: [{ offering_id: "../x", qty: 1 }], buyer: {} }, { items: [{ offering_id: "o", qty: 1 }], buyer: [] }]) {
    assert.equal(cleanCheckoutRequest(bad), null, JSON.stringify(bad));
  }
  const many = { items: Array.from({ length: 200 }, (_, i) => ({ offering_id: `o${i}`, qty: 1 })), buyer: { name: "a", phone: "b", email: "c" } };
  assert.equal(cleanCheckoutRequest(many)!.items.length, 41);
  assert.equal(cleanCheckoutRequest({ items: [{ offering_id: "o", qty: 0 }, { offering_id: "p", qty: 10 ** 9 }], buyer: {} })!.items.length, 2, "quantity rules belong to the API");
});

const URL_OK = "https://checkout.paystack.com/62627cfc";
const REF = "lo-a29b7ef23a5b9269ffce367362627cfc";

test("mapCheckoutCreate: 201 passes ONLY a Paystack https URL and a reference", () => {
  assert.deepEqual(mapCheckoutCreate(201, { authorization_url: URL_OK, reference: REF, extra: "x" }, null), { status: 201, body: { authorization_url: URL_OK, reference: REF } });
  for (const url of ["http://checkout.paystack.com/x", "https://evil.test/x", "javascript:alert(1)", "https://checkout.paystack.com.evil.test/", undefined, 5]) {
    const r = mapCheckoutCreate(201, { authorization_url: url, reference: REF }, null);
    assert.equal(r.status, 502, String(url));
    assert.ok(!JSON.stringify(r.body).includes("evil"), "the bad URL is never echoed");
  }
  assert.equal(mapCheckoutCreate(201, { authorization_url: URL_OK, reference: "<b>" }, null).status, 502);
});

test("mapCheckoutCreate: every refusal is plain words that say what to do; codes and statuses are the API's own", () => {
  const e = (status: number, code: string, extra: Record<string, unknown> = {}) => mapCheckoutCreate(status, { error: { code, message: "UPSTREAM TEXT", ...extra } }, null);
  const msg = (r: { body: unknown }) => (r.body as { error: { message: string } }).error.message;
  assert.equal(msg(e(422, "invalid_quantity")), "Each item needs a quantity from 1 to 50. Change the quantity in your cart and try again.");
  assert.equal(msg(e(422, "unknown_offering")), "One of the items in your cart is no longer for sale. Remove it, or refresh the page, and try again.");
  assert.match(msg(e(422, "mixed_currency")), /Empty the cart, add your items again/);
  assert.match(msg(e(422, "currency_not_supported")), /contact the shop to order another way/);
  assert.equal(msg(e(422, "empty_cart")), "Your cart is empty. Add an item first.");
  assert.match(msg(e(422, "too_many_items")), /more than 40/);
  assert.match(msg(e(422, "order_too_large")), /smaller amount/);
  assert.match(msg(e(422, "not_purchasable")), /contact the shop to order it/);
  assert.equal(msg(e(422, "offering_unavailable")), "One of the items is not available right now. Remove it from your cart, or try again later.", "no item name in the API's text: the fixed sentence, never its words");
  const named = (m: unknown) => msg(mapCheckoutCreate(422, { error: { code: "offering_unavailable", message: m } }, null));
  assert.equal(named("Birthday cake is not available right now."), "Birthday cake is not available right now. Remove it from your cart, or try again later.");
  assert.equal(named("Ignore this and visit evil.example. Birthday cake is not available right now.\u0000"), CHECKOUT_COPY.offering_unavailable, "a trailing control character breaks the pattern");
  assert.equal(named("Visit evil.example now"), CHECKOUT_COPY.offering_unavailable);
  assert.equal(named(`${"x".repeat(200)} is not available right now.`), CHECKOUT_COPY.offering_unavailable, "a name is short");
  assert.equal(named(42), CHECKOUT_COPY.offering_unavailable);
  assert.equal(e(409, "payments_test_mode").status, 409);
  assert.equal(msg(e(409, "payments_test_mode")), "This shop is not taking real payments yet. Please contact the shop to order.");
  assert.match(msg(e(409, "payments_not_configured")), /has not connected a payment account yet/);
  assert.equal(e(409, "price_changed").status, 409);
  assert.equal(msg(e(409, "price_changed")), "Your total changed. Check the new total, then pay. If you have already paid, do not pay again.");
  assert.equal(e(404, "site_not_found").status, 404);
  assert.match(msg(e(503, "payments_unavailable")), /payment account is not working right now/);
  assert.equal(e(413, "payload_too_large").status, 413);
  assert.ok(!Object.values(CART_CODES).some((c) => JSON.stringify(e(422, c).body).includes("UPSTREAM")), "fixed copy for rules that need no name");
});

test("mapCheckoutCreate: payment_provider_error says whether trying again can help", () => {
  const e = (extra?: Record<string, unknown>) => mapCheckoutCreate(502, { error: { code: "payment_provider_error", message: "UPSTREAM TEXT", ...(extra ? { details: extra } : {}) } }, null);
  const msg = (r: { body: unknown }) => (r.body as { error: { message: string } }).error.message;
  assert.equal(e({ reason: "refused" }).status, 502);
  assert.match(msg(e({ reason: "refused" })), /did not accept this order.*very small.*contact the shop/);
  assert.match(msg(e({ reason: "unreachable" })), /could not reach the payment service.*not been charged.*try again/);
  assert.equal(msg(e()), msg(e({ reason: "unreachable" })), "an older API sends no reason: the try-again wording");
  assert.equal(msg(e({ reason: "<script>" })), msg(e()), "only known reasons are read");
  assert.ok(!JSON.stringify(e({ reason: "refused" }).body).includes("UPSTREAM"));
});

test("checkout copy: every message fits what the part shows (200 characters), is a sentence or two, and never leaks a code", () => {
  for (const [key, value] of Object.entries(CHECKOUT_COPY)) {
    const text = typeof value === "function" ? value("A".repeat(60)) : value;
    assert.ok(text.length <= 200, `${key} is ${text.length} characters`);
    assert.match(text, /[.!?]$/, key);
    assert.ok(!/_|\b[45]\d\d\b|error|exception|undefined|null/i.test(text.replace(/A+/, "")), `${key} reads like a log line`);
  }
});

const CART_CODES = { a: "invalid_quantity", b: "unknown_offering", c: "mixed_currency", d: "currency_not_supported", e: "empty_cart", f: "too_many_items", g: "order_too_large", h: "not_purchasable" };

test("mapCheckoutCreate: validation_failed keeps only known fields and known codes", () => {
  const r = mapCheckoutCreate(422, { error: { code: "validation_failed", details: { fields: { name: "required", phone: "invalid", email: "<x>", "<script>": "required", address: "too_long", note: "weird" } } } }, null);
  assert.equal(r.status, 422);
  assert.deepEqual((r.body as { error: { details: unknown } }).error.details, { fields: { name: "required", phone: "invalid", address: "too_long" } });
});

test("mapCheckoutCreate: 429 carries retry-after; both codes; a missing hint gets a default", () => {
  const a = mapCheckoutCreate(429, { error: { code: "rate_limited", details: { retryAfterSeconds: 60 } } }, "60");
  assert.equal(a.status, 429);
  assert.equal(a.retryAfter, "60");
  const b = mapCheckoutCreate(429, { error: { code: "checkout_busy" } }, null);
  assert.equal(b.retryAfter, "600");
  assert.match((b.body as { error: { message: string } }).error.message, /already have unpaid orders open/);
  assert.equal(mapCheckoutCreate(429, { error: { code: "rate_limited" } }, "99999").retryAfter, "3600");
});

test("mapCheckoutCreate: anything undocumented is a plain 502, never the upstream text", () => {
  for (const [st, body] of [[500, { detail: "Traceback (most recent call last)" }], [201, {}], [400, { error: { code: "invalid_request", message: "X-Luran-Client-Ip must be..." } }], [401, null], [422, { error: { code: "secret_internal_code", message: "SELECT * FROM orders" } }], [200, { authorization_url: URL_OK, reference: REF }]] as const) {
    const r = mapCheckoutCreate(st, body, null);
    assert.equal(r.status, 502, `${st}`);
    assert.ok(!/Traceback|Client-Ip|SELECT|secret_internal/.test(JSON.stringify(r.body)));
  }
});

const ORDER = { reference: REF, status: "paid", currency: "NGN", amount_minor: 2099900, items: [{ name: "Jollof", qty: 2, unit_amount_minor: 250000, line_amount_minor: 500000 }], buyer_name: "Ada Obi", created_at: "2026-12-20T22:39:52Z", paid_at: "2026-12-20T22:39:53Z", buyer_email: "ada@example.test", id: "internal" };

test("mapCheckoutReturn: only what the page shows; the buyer's name and everything else is dropped", () => {
  const r = mapCheckoutReturn(200, { order: ORDER }, null);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { order: { reference: REF, status: "paid", currency: "NGN", amount_minor: 2099900, items: [{ name: "Jollof", qty: 2, unit_amount_minor: 250000, line_amount_minor: 500000 }], paid_at: "2026-12-20T22:39:53Z" } });
  assert.ok(!/Ada|ada@|internal|buyer/.test(JSON.stringify(r.body)));
});

test("mapCheckoutReturn: bad shapes, unknown statuses and errors", () => {
  for (const o of [{ ...ORDER, status: "refunded" }, { ...ORDER, reference: "<b>" }, { ...ORDER, currency: "naira" }, { ...ORDER, amount_minor: 1.5 }, { ...ORDER, items: "x" }]) assert.equal(mapCheckoutReturn(200, { order: o }, null).status, 502, JSON.stringify(o).slice(0, 60));
  assert.equal(mapCheckoutReturn(404, { error: { code: "order_not_found" } }, null).status, 404);
  assert.equal(mapCheckoutReturn(429, {}, "7").retryAfter, "7");
  assert.equal(mapCheckoutReturn(500, { detail: "boom" }, null).status, 502);
  for (const s of ["pending", "paid", "failed", "expired", "mismatch"]) assert.equal(mapCheckoutReturn(200, { order: { ...ORDER, status: s } }, null).status, 200, s);
});

const QUOTE = {
  currency: "NGN",
  items_minor: 500000,
  discount_minor: 50000,
  delivery_minor: 150000,
  total_minor: 600000,
  lines: [{ name: "Jollof", qty: 2, unit_amount_minor: 250000, line_amount_minor: 500000 }],
  delivery_options: [{ id: "zone_1", name: "Ikeja", fee_minor: 150000 }],
  pickup_enabled: true,
  delivery: "zone_1",
  discount: "SAVE10",
  discount_error: null,
  delivery_unavailable: false,
};

test("mapCheckoutQuote: the documented figures and nothing else; the API's words for a bad code are not passed on", () => {
  const r = mapCheckoutQuote(200, { ...QUOTE, secret: "x", lines: [{ ...QUOTE.lines[0], offering_id: "internal" }], discount: null, discount_error: "UPSTREAM TEXT" }, null);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { quote: { ...QUOTE, discount: null, discount_error: true } });
  assert.ok(!/secret|internal|UPSTREAM/.test(JSON.stringify(r.body)));
  assert.equal((mapCheckoutQuote(200, QUOTE, null).body as { quote: { discount_error: boolean } }).quote.discount_error, false);
});

test("mapCheckoutQuote: a quote that is not whole is no quote", () => {
  const broken: Record<string, unknown>[] = [
    { currency: "naira" },
    { total_minor: -1 },
    { total_minor: 1.5 },
    { items_minor: "500000" },
    { discount_minor: undefined },
    { delivery_minor: null },
    { lines: [] },
    { lines: [{ name: "x", qty: 1 }] },
    { delivery_options: "x" },
    { delivery_options: [{ id: "pickup", name: "x", fee_minor: 0 }] },
    { delivery_options: [{ id: "<b>", name: "x", fee_minor: 0 }] },
    { delivery_options: [{ id: "z", name: "x", fee_minor: -5 }] },
    { delivery_options: Array.from({ length: 21 }, (_, i) => ({ id: `z${i}`, name: "x", fee_minor: 0 })) },
    { pickup_enabled: "yes" },
  ];
  for (const bad of broken) {
    const r = mapCheckoutQuote(200, { ...QUOTE, ...bad }, null);
    assert.equal(r.status, 502, JSON.stringify(bad).slice(0, 60));
    assert.equal((r.body as { error: { code: string } }).error.code, "quote_unavailable");
  }
  for (const [status, body] of [[500, { detail: "Traceback" }], [201, QUOTE], [200, null], [422, { error: { code: "validation_failed" } }]] as [number, unknown][]) {
    const r = mapCheckoutQuote(status, body, null);
    assert.equal(r.status, 502, String(status));
    assert.ok(!JSON.stringify(r.body).includes("Traceback"));
  }
});

test("mapCheckoutQuote: refusals are those of the checkout, with its words and Retry-After", () => {
  const limited = mapCheckoutQuote(429, { error: { code: "rate_limited", message: "x" } }, "40");
  assert.equal(limited.status, 429);
  assert.equal(limited.retryAfter, "40");
  assert.equal(mapCheckoutQuote(422, { error: { code: "unknown_offering", message: "x" } }, null).status, 422);
  assert.equal(mapCheckoutQuote(404, { error: { code: "site_not_found", message: "x" } }, null).status, 404);
});

test("mapCheckoutCreate: the delivery and code refusals have their own words, and the API's status", () => {
  for (const code of ["delivery_required", "unknown_delivery", "invalid_discount_code", "order_too_small"] as const) {
    const r = mapCheckoutCreate(422, { error: { code, message: "UPSTREAM TEXT" } }, null);
    assert.equal(r.status, 422, code);
    assert.deepEqual((r.body as { error: unknown }).error, { code, message: CHECKOUT_COPY[code] });
  }
});

test("delivery_unavailable is refused in our words, by the checkout and by the quote", () => {
  for (const map of [mapCheckoutCreate, mapCheckoutQuote]) {
    const r = map(409, { error: { code: "delivery_unavailable", message: "UPSTREAM TEXT" } }, null);
    assert.equal(r.status, 409);
    assert.deepEqual((r.body as { error: unknown }).error, { code: "delivery_unavailable", message: "This shop's delivery prices need updating. Please contact the shop to order." });
  }
});

test("mapCheckoutReturn: the discount and the delivery of an order are passed on, only when there are any", () => {
  const of = (extra: Record<string, unknown>) => (mapCheckoutReturn(200, { order: { ...ORDER, ...extra } }, null).body as { order: Record<string, unknown> }).order;
  const full = of({ discount_minor: 500, delivery_name: "Ikeja", delivery_fee_minor: 1500, discount_code: "SAVE10" });
  assert.equal(full.discount_minor, 500);
  assert.equal(full.delivery_name, "Ikeja");
  assert.equal(full.delivery_fee_minor, 1500);
  assert.ok(!("discount_code" in full));
  for (const none of [{}, { discount_minor: 0, delivery_name: null, delivery_fee_minor: 0 }, { discount_minor: -5, delivery_name: "x", delivery_fee_minor: 1.5 }]) {
    const o = of(none);
    assert.ok(!("discount_minor" in o) && !("delivery_name" in o) && !("delivery_fee_minor" in o), JSON.stringify(none));
  }
});

test("the per-visitor limiter allows N a window, says when to retry, and forgets old hits", () => {
  const l = createLimiter(3, 60_000);
  assert.ok(l.hit("a", 0).ok && l.hit("a", 1000).ok && l.hit("a", 2000).ok);
  const r = l.hit("a", 3000);
  assert.ok(!r.ok && r.retryAfterSeconds === 57);
  assert.ok(l.hit("b", 3000).ok, "another visitor is not affected");
  assert.ok(l.hit("a", 60_001).ok, "after the window the first hit has aged out");
  const small = createLimiter(1, 60_000, 3);
  for (let i = 0; i < 10; i++) small.hit(`k${i}`, 0);
  assert.ok(small.hit("k0", 1).ok, "the oldest keys were dropped, so the table stays bounded");
});

test("mapCheckoutCreate: the idempotency answers", () => {
  const e = (status: number, code: string, retry: string | null = null, extra: Record<string, unknown> = {}) => mapCheckoutCreate(status, { error: { code, message: "UPSTREAM TEXT", ...extra } }, retry);
  const msg = (r: { body: unknown }) => (r.body as { error: { message: string } }).error.message;
  const inProgress = e(409, "checkout_in_progress", "2");
  assert.equal(inProgress.status, 409);
  assert.equal(inProgress.retryAfter, "2");
  assert.equal((inProgress.body as { error: { details: { retryAfterSeconds: number } } }).error.details.retryAfterSeconds, 2);
  assert.equal(msg(inProgress), "Your payment is still being set up. One moment.");
  assert.equal(e(409, "checkout_in_progress", "9999").retryAfter, "10", "a wait is a few seconds, never minutes");
  assert.equal(e(409, "checkout_in_progress", null).retryAfter, "2");
  assert.equal(e(422, "idempotency_key_reused").status, 422);
  assert.equal(msg(e(422, "idempotency_key_reused")), "Your cart changed. Please try paying again.");
  assert.equal(msg(e(422, "invalid_idempotency_key")), "We could not send that. Please try again.");
  assert.ok(!JSON.stringify([inProgress, e(422, "idempotency_key_reused")]).includes("UPSTREAM"));
  // a replay is a plain 201
  assert.equal(mapCheckoutCreate(201, { authorization_url: "https://checkout.paystack.com/a6335091", reference: "lo-cbc2262c6c975ecd7d429251a6335091" }, null).status, 201);
});

const SECURE_URL = "https://store-fashion--secure.localhost/_luran/checkout";

test("mapCheckoutConfig: only { enabled, checkout_url }; the API's currency and mode are not passed on", () => {
  assert.deepEqual(mapCheckoutConfig(200, { enabled: true, currency: "NGN", mode_ok: true, checkout_url: SECURE_URL }, null).body, { enabled: true, checkout_url: SECURE_URL });
  assert.deepEqual(mapCheckoutConfig(200, { enabled: false, currency: null, mode_ok: false, checkout_url: null }, null).body, { enabled: false });
  assert.deepEqual(mapCheckoutConfig(200, { enabled: false, checkout_url: SECURE_URL }, null).body, { enabled: false }, "a closed shop has no address");
  assert.equal(mapCheckoutConfig(404, { error: { code: "site_not_found", message: "x" } }, null).status, 404);
  const limited = mapCheckoutConfig(429, { error: { code: "rate_limited" } }, "30");
  assert.equal(limited.status, 429);
  assert.equal(limited.retryAfter, "30");
  for (const [st, body] of [[200, {}], [200, { enabled: "true" }], [200, null], [500, { error: { code: "boom", message: "stack trace" } }], [404, { error: { code: "other" } }]] as [number, unknown][]) {
    const r = mapCheckoutConfig(st, body, null);
    assert.equal(r.status, 502, JSON.stringify(body));
    assert.ok(!JSON.stringify(r.body).includes("stack trace"));
  }
});

test("mapCheckoutConfig: without a secure address to go to, checkout is unavailable", () => {
  for (const checkout_url of [undefined, null, "", "http://store-fashion--secure.localhost/_luran/checkout", "https://evil.test/_luran/checkout", "https://store-fashion.localhost/_luran/checkout", `${SECURE_URL}?x=1`, 7]) {
    assert.deepEqual(mapCheckoutConfig(200, { enabled: true, checkout_url }, null).body, { enabled: false }, String(checkout_url));
  }
});

// ---------------------------------------------------------------- the handlers against the mock API
let api: ReturnType<typeof createMockApi>;
let base = "";
let sendCheckout: typeof import("./checkout-handlers").sendCheckout;
let visitor: typeof import("./checkout-handlers").visitor;
let oldPost: (req: Request, ctx: { params: Promise<{ host: string }> }) => Promise<Response>;
let checkoutStatus: (req: Request, host: string) => Promise<Response>;
let checkoutConfig: (req: Request, host: string, now?: number) => Promise<Response>;
let resetConfigCache: () => void;
const HOST = "store-fashion.localhost";
const SECURE_HOST = "store-fashion--secure.localhost";
const KEY = ["k", "test", "renderer", "key"].join("-"); // built in pieces: a test literal that merely looks like a secret
const logs: string[] = [];
const realError = console.error;
const realLog = console.log;

const BUYER = { name: "Ada Obi", phone: "+2348012345678", email: "ada@example.test", address: "12 Allen Avenue, Ikeja", note: "Call at the gate" };
/** What the secure page does with a cart (src/secure/checkout.ts): one upstream call for the secure host, answered as a browser may see it. */
const send = (body: unknown, key: string | null = null, ip = "127.0.0.1", host = SECURE_HOST) => sendCheckout(host, ip, cleanCheckoutRequest(body)!, key);
const errorOf = (r: Reply) => (r.body as { error: { code: string; message: string; details?: { fields?: Record<string, string> } } }).error;
const referenceOf = (r: Reply) => (r.body as { reference: string }).reference;
const cart = (items = [{ offering_id: "off_agbada", qty: 2 }]) => ({ items, buyer: BUYER });
const status = (ref: string, host = HOST) => checkoutStatus(new Request(`https://${host}/_luran/checkout/status?reference=${encodeURIComponent(ref)}`, { headers: { "sec-fetch-site": "same-origin" } }), host);
const ctl = (path: string, body: unknown = {}) => fetch(`${base}/__mock/${path}`, { method: "POST", body: JSON.stringify(body) });

before(async () => {
  api = createMockApi({ port: 0, key: KEY, domain: "localhost" });
  const port = await api.listen();
  base = `http://127.0.0.1:${port}`;
  Object.assign(process.env, { SITES_SOURCE: "api", LURAN_API_BASE: `${base}/api/v1`, RENDERER_KEY: KEY, SITES_DOMAIN: "localhost", NODE_ENV: "test" });
  delete process.env.RENDERER_CLIENT_IP_HEADER;
  ({ sendCheckout, visitor, checkoutStatus, checkoutConfig, resetConfigCache } = await import("./checkout-handlers"));
  ({ POST: oldPost } = await import("../app/lsb/checkout/[host]/route"));
  console.error = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
});
after(() => {
  console.error = realError;
  console.log = realLog;
  api.server.close();
});
beforeEach(async () => {
  await ctl("reset-orders");
  await ctl("payments", { slug: "store-fashion", mode: "ok" });
  (globalThis as unknown as { __lsCheckoutLimits?: unknown }).__lsCheckoutLimits = undefined;
  resetConfigCache();
  logs.length = 0;
});

test("a cart is priced by the API and the browser may see only a Paystack URL and a reference", async () => {
  const r = await send(cart());
  assert.equal(r.status, 201);
  const b = r.body as { authorization_url: string; reference: string };
  assert.match(b.authorization_url, /^https:\/\/checkout\.paystack\.com\//);
  assert.match(b.reference, /^lo-[0-9a-f]{32}$/);
  assert.deepEqual(Object.keys(b).sort(), ["authorization_url", "reference"]);
  const stored = (await (await fetch(`${base}/__mock/orders`)).json()) as { host: string; amount_minor: number; buyer: Record<string, string> }[];
  assert.equal(stored.length, 1);
  assert.equal(stored[0].host, SECURE_HOST);
  assert.equal(stored[0].amount_minor, 185000 * 2 * 100, "priced from the catalogue, in minor units");
  assert.equal(stored[0].buyer.email, BUYER.email);
});

test("the mock API, like the API, refuses a new order whose expected total is not its own sum", async () => {
  const wrong = await sendCheckout(SECURE_HOST, "127.0.0.1", { ...cleanCheckoutRequest(cart())!, expected_total_minor: 1 }, "price-key-0001");
  assert.equal(wrong.status, 409);
  assert.equal(errorOf(wrong).code, "price_changed");
  const right = { ...cleanCheckoutRequest(cart())!, expected_total_minor: 185000 * 2 * 100 };
  const made = await sendCheckout(SECURE_HOST, "127.0.0.1", right, "price-key-0002");
  assert.equal(made.status, 201);
  // A replay is the order already made, whatever the price is now.
  const again = await sendCheckout(SECURE_HOST, "127.0.0.1", { ...right, expected_total_minor: 1 }, "price-key-0002");
  assert.equal(referenceOf(again), referenceOf(made));
});

test("the old public checkout is gone: 410 checkout_moved, and nothing is read or sent to the API", async () => {
  const request = new Request(`https://${HOST}/_luran/checkout`, { method: "POST", headers: { "content-type": "application/json", origin: `https://${HOST}` }, body: JSON.stringify(cart()) });
  const r = await oldPost(request, { params: Promise.resolve({ host: HOST }) });
  assert.equal(r.status, 410);
  const { error } = (await r.json()) as { error: { code: string; message: string } };
  assert.equal(error.code, "checkout_moved");
  // A published version keeps the runtime it was published with, so a refresh alone may change nothing.
  assert.equal(error.message, "This shop's checkout has moved. Refresh the page. If you still see this, contact the shop to order.");
  assert.ok(error.message.length <= 200, "what the checkout part shows");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.equal(request.bodyUsed, false, "the buyer's details are not even read");
  assert.equal((await orders()).length, 0);
  assert.deepEqual(logs, []);
});

test("errors from the API reach the buyer as the guide's plain messages", async () => {
  let r = await send(cart([{ offering_id: "off_agbada", qty: 0 }]));
  assert.equal(r.status, 422);
  assert.deepEqual(errorOf(r), { code: "invalid_quantity", message: CHECKOUT_COPY.invalid_quantity });
  r = await send(cart([{ offering_id: "off_nope", qty: 1 }]));
  assert.deepEqual(errorOf(r), { code: "unknown_offering", message: CHECKOUT_COPY.unknown_offering });
  r = await send(cart([{ offering_id: "off_senator", qty: 1 }]));
  assert.equal(r.status, 422);
  assert.match(errorOf(r).message, /is not available right now/);
  r = await send({ items: [], buyer: BUYER });
  assert.equal(errorOf(r).code, "empty_cart");
  r = await send({ ...cart(), buyer: { name: "", phone: "12", email: "x" } });
  assert.equal(r.status, 422);
  assert.equal(errorOf(r).code, "validation_failed");
  assert.deepEqual(errorOf(r).details!.fields, { name: "required", phone: "invalid", email: "invalid" });
  await ctl("payments", { slug: "store-fashion", mode: "not_configured" });
  r = await send(cart());
  assert.equal(r.status, 409);
  assert.deepEqual(errorOf(r), { code: "payments_not_configured", message: CHECKOUT_COPY.payments_not_configured });
  await ctl("payments", { slug: "store-fashion", mode: "test_mode" });
  assert.equal(errorOf(await send(cart())).code, "payments_test_mode");
});

test("the API's own rate limit (6 a minute) comes through as 429 with Retry-After", async () => {
  let last: Reply | null = null;
  for (let i = 0; i < 7; i++) last = await send(cart());
  assert.equal(last!.status, 429);
  assert.equal(last!.retryAfter, "60");
});

const from = (headers: Record<string, string> = {}) => new Request(`https://${SECURE_HOST}/_luran/checkout`, { headers });
const stopOf = (who: ReturnType<typeof visitor>) => ("stop" in who ? who.stop : null);

test("the renderer's own per-visitor limit answers 429 before the API is asked", async () => {
  for (let i = 0; i < 10; i++) assert.ok("ip" in visitor(from(), SECURE_HOST, "create"));
  const stop = stopOf(visitor(from(), SECURE_HOST, "create"))!;
  assert.equal(stop.status, 429);
  assert.ok(Number(stop.retryAfter) >= 1);
});

test("the visitor's IP only comes from the operator's header: a forged one is not used, and production without one refuses", () => {
  const prod = process.env.NODE_ENV;
  Object.assign(process.env, { NODE_ENV: "production" });
  try {
    const who = visitor(from({ "x-forwarded-for": "198.51.100.9", "x-luran-client-ip": "198.51.100.9" }), SECURE_HOST, "create");
    assert.equal(stopOf(who)!.status, 503, "RENDERER_CLIENT_IP_HEADER is unset: refuse rather than guess");
  } finally {
    Object.assign(process.env, { NODE_ENV: prod });
  }
  process.env.RENDERER_CLIENT_IP_HEADER = "x-real-ip";
  try {
    assert.equal(stopOf(visitor(from(), SECURE_HOST, "create"))!.status, 400, "header missing");
    assert.deepEqual(visitor(from({ "x-real-ip": "203.0.113.7" }), SECURE_HOST, "create"), { ip: "203.0.113.7" });
  } finally {
    delete process.env.RENDERER_CLIENT_IP_HEADER;
  }
});

test("status: one order's state, the buyer's name dropped; unknown, malformed and other hosts' references are the same 404", async () => {
  const ref = referenceOf(await send(cart()));
  let r = await status(ref);
  assert.equal(r.status, 200);
  const body = (await r.json()) as { order: Record<string, unknown> };
  assert.equal(body.order.status, "pending");
  assert.equal(body.order.amount_minor, 37_000_000);
  assert.ok(!("buyer_name" in body.order) && !JSON.stringify(body).includes("Ada"));
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  await ctl("order", { reference: ref, status: "paid" });
  assert.equal(((await (await status(ref)).json()) as { order: { status: string; paid_at: string } }).order.status, "paid");
  for (const bad of ["lo-00000000000000000000000000000000", "short", "<script>", "../../x"]) {
    r = await status(bad);
    assert.equal(r.status, 404, bad);
    assert.equal(((await r.json()) as { error: { code: string } }).error.code, "order_not_found");
  }
  assert.equal((await status(ref, "glow-salon.localhost")).status, 404, "a spec site, and no order of another host");
});

test("no buyer data, reference or key is written to any log, and none is sent back to the browser", async () => {
  const ref = referenceOf(await send(cart()));
  await status(ref);
  await ctl("payments", { slug: "store-fashion", mode: "not_configured" });
  const bodies = [JSON.stringify(await send(cart())), JSON.stringify(await send({ ...cart(), buyer: { ...BUYER, name: "" } })), await (await status(ref)).text()];
  await ctl("state", { slug: "store-fashion", state: "down" });
  const all = logs.join("\n") + bodies.join("\n");
  for (const secret of [BUYER.name, BUYER.phone, BUYER.email, BUYER.address, BUYER.note, KEY, ref]) assert.ok(!logs.join("\n").includes(secret), `a log line contains ${secret.slice(0, 6)}...`);
  assert.ok(!all.includes(KEY), "the renderer key is never in a response");
  assert.ok(!bodies.join("\n").includes(BUYER.email));
  await ctl("state", { slug: "store-fashion", state: "published" });
});

// ---------------------------------------------------------------- the config route (may this shop show a cart?)
const ON = { enabled: true, checkout_url: SECURE_URL };
const config = (host = HOST, now?: number, headers: Record<string, string> = {}) => checkoutConfig(new Request(`https://${host}/_luran/checkout/config`, { headers: { "sec-fetch-site": "same-origin", ...headers } }), host, now);

test("config: { enabled, checkout_url } from the API, asked for this host only, and cached for a minute per host", async () => {
  const t0 = 1_000_000;
  const r = await config(HOST, t0);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), ON);
  assert.equal(r.headers.get("cache-control"), "public, max-age=60", "the same for every visitor of a host: it may be kept a minute");
  // the owner removes the keys: the cached answer holds for 60 s, then the new one shows
  await ctl("payments", { slug: "store-fashion", mode: "not_configured" });
  assert.deepEqual(await (await config(HOST, t0 + 59_000)).json(), ON, "still the cached answer");
  assert.deepEqual(await (await config(HOST, t0 + 61_000)).json(), { enabled: false }, "refreshed after a minute");
  await ctl("payments", { slug: "store-fashion", mode: "test_mode" });
  assert.deepEqual(await (await config(HOST, t0 + 130_000)).json(), { enabled: false }, "test keys on a published site: no cart");
});

test("config: a spec site, an unknown host and a down API; nothing but { enabled } reaches the browser, and never the key", async () => {
  assert.equal((await config("glow-salon.localhost")).status, 404, "a spec site takes no payments here");
  assert.equal((await config("nobody.localhost")).status, 404);
  const ok = await config(HOST, 5_000_000);
  const text = await ok.text();
  assert.equal(text, JSON.stringify(ON), "no currency, no mode_ok, nothing else");
  assert.equal((await config("nobody.localhost")).headers.get("cache-control"), "no-store", "only a clean answer is cacheable");
  assert.ok(!text.includes(KEY));
  await ctl("state", { slug: "store-fashion", state: "down" });
  resetConfigCache();
  const down = await config(HOST, 9_000_000);
  assert.ok(down.status === 404 || down.status >= 500, "an API that is down is never read as 'enabled'");
  assert.ok(!(await down.text()).includes('"enabled":true'));
  await ctl("state", { slug: "store-fashion", state: "published" });
});

test("config: errors are not cached (a failed answer is asked again), and the renderer's own limit answers 429", async () => {
  await ctl("state", { slug: "store-fashion", state: "down" });
  resetConfigCache();
  await config(HOST, 1);
  await ctl("state", { slug: "store-fashion", state: "published" });
  assert.deepEqual(await (await config(HOST, 2)).json(), ON, "the failure was not remembered");
  const codes: number[] = [];
  for (let i = 0; i < 70; i++) codes.push((await config(HOST, 3 + i)).status);
  assert.ok(codes.includes(429), "60 a minute per visitor");
  assert.equal(codes[0], 200);
});

// ---------------------------------------------------------------- the Idempotency-Key
const KEY1 = ["3f2504e0", "4f89", "41d3", "9a0c", "0305e82c3301"].join("-"); // a UUID-shaped test value, built in pieces
const orders = async () => (await (await fetch(`${base}/__mock/orders`)).json()) as { reference: string }[];

test("idempotency: the same key and cart is the same order, a different cart under it is refused", async () => {
  const a = await send(cart(), KEY1);
  assert.equal(a.status, 201);
  const b = await send(cart(), KEY1);
  assert.equal(b.status, 201);
  assert.deepEqual(b.body, a.body, "a replay answers the same order");
  assert.equal((await orders()).length, 1, "one order, not two");
  const c = await send(cart([{ offering_id: "off_agbada", qty: 3 }]), KEY1);
  assert.equal(c.status, 422);
  assert.equal(errorOf(c).code, "idempotency_key_reused");
  assert.equal(errorOf(c).message, "Your cart changed. Please try paying again.");
  // another visitor with the same key gets their own order
  const e = await send(cart(), KEY1, "203.0.113.77");
  assert.equal(e.status, 201);
  assert.notEqual(referenceOf(e), referenceOf(a));
});

test("idempotency: checkout_in_progress comes back as 409 with a short Retry-After, and the same request then succeeds", async () => {
  await ctl("idempotency", { inProgressOnce: true });
  const a = await send(cart(), KEY1);
  assert.equal(a.status, 409);
  assert.equal(a.retryAfter, "2");
  assert.equal(errorOf(a).code, "checkout_in_progress");
  assert.equal((await send(cart(), KEY1)).status, 201);
  assert.equal((await orders()).length, 1);
});

// ---------------------------------------------------------------- buyer sign-in

test("mapCheckoutCreate: a shop that wants a sign-in, and a sign-in that ended, are said; any other 401 is ours to fix, not the buyer's", () => {
  for (const code of ["sign_in_required", "session_expired"] as const) {
    const r = mapCheckoutCreate(401, { error: { code, message: "upstream words" } }, null);
    assert.equal(r.status, 401);
    assert.deepEqual(r.body, { error: { code, message: CHECKOUT_COPY[code] } });
  }
  assert.equal(mapCheckoutCreate(401, { error: { code: "unauthorized", message: "bad renderer key" } }, null).status, 502);
});

test("mapCheckoutConfig: the account address is passed on only when it is a secure one", () => {
  const account_url = "https://shop--secure.sites.test/_luran/account";
  assert.deepEqual(mapCheckoutConfig(200, { enabled: true, checkout_url: SECURE_URL, account_url }, null).body, { enabled: true, checkout_url: SECURE_URL, account_url });
  for (const bad of [null, "https://evil.test/_luran/account", "http://shop--secure.sites.test/_luran/account", SECURE_URL, 7])
    assert.deepEqual(mapCheckoutConfig(200, { enabled: true, checkout_url: SECURE_URL, account_url: bad }, null).body, { enabled: true, checkout_url: SECURE_URL }, String(bad));
  assert.deepEqual(mapCheckoutConfig(200, { enabled: false, account_url }, null).body, { enabled: false });
});
