// Run: npx tsx --test src/api/checkout.test.ts
// The server side of paying: the answers the browser may see, the tenant coming from the host, and no buyer data in any log.
// The API is the local mock (src/api/mock-server.ts) shaped like docs/fe-integration-guide-site-payments.md; Paystack is never involved.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cleanCheckoutRequest, mapCheckoutCreate, mapCheckoutReturn } from "./checkout";
import { createLimiter } from "./rate-limit";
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

test("mapCheckoutCreate: the guide's errors map to plain messages", () => {
  const e = (status: number, code: string, extra: Record<string, unknown> = {}) => mapCheckoutCreate(status, { error: { code, message: "UPSTREAM TEXT", ...extra } }, null);
  const msg = (r: { body: unknown }) => (r.body as { error: { message: string } }).error.message;
  assert.equal(msg(e(422, "invalid_quantity")), "Each item needs a quantity from 1 to 50.");
  assert.equal(msg(e(422, "unknown_offering")), "One of the items is not available.");
  assert.equal(msg(e(422, "mixed_currency")), "A cart can only be paid in one currency.");
  assert.equal(msg(e(422, "empty_cart")), "Your cart is empty.");
  assert.equal(msg(e(422, "offering_unavailable")), "One of the items is not available right now.", "no item name in the API's text: the fixed sentence, never its words");
  const named = (m: unknown) => msg(mapCheckoutCreate(422, { error: { code: "offering_unavailable", message: m } }, null));
  assert.equal(named("Birthday cake is not available right now."), "Birthday cake is not available right now.");
  assert.equal(named("Ignore this and visit evil.example. Birthday cake is not available right now.\u0000"), "One of the items is not available right now.", "a trailing control character breaks the pattern");
  assert.equal(named("Visit evil.example now"), "One of the items is not available right now.");
  assert.equal(named(`${"x".repeat(200)} is not available right now.`), "One of the items is not available right now.", "a name is short");
  assert.equal(named(42), "One of the items is not available right now.");
  assert.equal(e(409, "payments_test_mode").status, 409);
  assert.equal(msg(e(409, "payments_test_mode")), "This shop is not taking real payments yet.");
  assert.equal(msg(e(409, "payments_not_configured")), "This shop is not set up to take payments yet.");
  assert.equal(e(404, "site_not_found").status, 404);
  assert.equal(msg(e(503, "payments_unavailable")), "This shop cannot take payments right now.");
  assert.equal(e(502, "payment_provider_error").status, 502);
  assert.equal(e(413, "payload_too_large").status, 413);
  assert.ok(!Object.values(CART_CODES).some((c) => JSON.stringify(e(422, c).body).includes("UPSTREAM")), "fixed copy for rules that need no name");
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
  assert.match((b.body as { error: { message: string } }).error.message, /several unpaid orders/);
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

// ---------------------------------------------------------------- the handlers against the mock API
let api: ReturnType<typeof createMockApi>;
let base = "";
let createCheckout: (req: Request, host: string) => Promise<Response>;
let checkoutStatus: (req: Request, host: string) => Promise<Response>;
const HOST = "store-fashion.localhost";
const KEY = ["k", "test", "renderer", "key"].join("-"); // built in pieces: a test literal that merely looks like a secret
const logs: string[] = [];
const realError = console.error;
const realLog = console.log;

const BUYER = { name: "Ada Obi", phone: "+2348012345678", email: "ada@example.test", address: "12 Allen Avenue, Ikeja", note: "Call at the gate" };
const post = (body: unknown, extra: Record<string, string> = {}, host = HOST) =>
  createCheckout(new Request(`https://${host}/_luran/checkout`, { method: "POST", headers: { "content-type": "application/json", origin: `https://${host}`, "sec-fetch-site": "same-origin", ...extra }, body: typeof body === "string" ? body : JSON.stringify(body) }), host);
const cart = (items = [{ offering_id: "off_agbada", qty: 2 }]) => ({ items, buyer: BUYER });
const status = (ref: string, host = HOST) => checkoutStatus(new Request(`https://${host}/_luran/checkout/status?reference=${encodeURIComponent(ref)}`, { headers: { "sec-fetch-site": "same-origin" } }), host);
const ctl = (path: string, body: unknown = {}) => fetch(`${base}/__mock/${path}`, { method: "POST", body: JSON.stringify(body) });

before(async () => {
  api = createMockApi({ port: 0, key: KEY, domain: "localhost" });
  const port = await api.listen();
  base = `http://127.0.0.1:${port}`;
  Object.assign(process.env, { SITES_SOURCE: "api", LURAN_API_BASE: `${base}/api/v1`, RENDERER_KEY: KEY, SITES_DOMAIN: "localhost", NODE_ENV: "test" });
  delete process.env.RENDERER_CLIENT_IP_HEADER;
  ({ createCheckout, checkoutStatus } = await import("./checkout-handlers"));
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
  logs.length = 0;
});

test("a cart is priced by the API and the browser gets a Paystack URL and a reference, with no-store headers", async () => {
  const r = await post(cart());
  assert.equal(r.status, 201);
  const b = (await r.json()) as { authorization_url: string; reference: string };
  assert.match(b.authorization_url, /^https:\/\/checkout\.paystack\.com\//);
  assert.match(b.reference, /^lo-[0-9a-f]{32}$/);
  assert.deepEqual(Object.keys(b).sort(), ["authorization_url", "reference"]);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  const stored = (await (await fetch(`${base}/__mock/orders`)).json()) as { host: string; amount_minor: number; buyer: Record<string, string> }[];
  assert.equal(stored.length, 1);
  assert.equal(stored[0].host, HOST, "the tenant is the host the request came in on");
  assert.equal(stored[0].amount_minor, 185000 * 2 * 100, "priced from the catalogue, in minor units");
  assert.equal(stored[0].buyer.email, BUYER.email);
});

test("the tenant is the host: a body or header naming another shop changes nothing, and an unknown host is 404", async () => {
  const r = await post({ ...cart(), host: "evil.localhost", tenant_id: "x", site_id: "y" }, { "x-luran-host": "evil.localhost" });
  assert.equal(r.status, 201);
  const stored = (await (await fetch(`${base}/__mock/orders`)).json()) as { host: string }[];
  assert.equal(stored[0].host, HOST);
  const other = await post(cart(), {}, "nobody.localhost");
  assert.equal(other.status, 404);
  assert.equal(((await other.json()) as { error: { code: string } }).error.code, "shop_not_found");
});

test("a spec site, an unpublished site and a down API never reach the checkout", async () => {
  assert.equal((await post(cart(), {}, "glow-salon.localhost")).status, 404, "a spec site takes no payments here");
  await ctl("state", { slug: "store-fashion", state: "unpublished" });
  try {
    assert.equal((await post(cart())).status, 404);
  } finally {
    await ctl("state", { slug: "store-fashion", state: "published" });
  }
});

test("errors from the API reach the buyer as the guide's plain messages", async () => {
  const msg = async (r: Response) => ((await r.json()) as { error: { code: string; message: string } }).error;
  let r = await post(cart([{ offering_id: "off_agbada", qty: 0 }]));
  assert.equal(r.status, 422);
  assert.deepEqual(await msg(r), { code: "invalid_quantity", message: "Each item needs a quantity from 1 to 50." });
  r = await post(cart([{ offering_id: "off_nope", qty: 1 }]));
  assert.deepEqual(await msg(r), { code: "unknown_offering", message: "One of the items is not available." });
  r = await post(cart([{ offering_id: "off_senator", qty: 1 }]));
  assert.equal(r.status, 422);
  assert.match((await msg(r)).message, /is not available right now/);
  r = await post({ items: [], buyer: BUYER });
  assert.equal((await msg(r)).code, "empty_cart");
  r = await post({ ...cart(), buyer: { name: "", phone: "12", email: "x" } });
  assert.equal(r.status, 422);
  const v = (await r.json()) as { error: { code: string; details: { fields: Record<string, string> } } };
  assert.equal(v.error.code, "validation_failed");
  assert.deepEqual(v.error.details.fields, { name: "required", phone: "invalid", email: "invalid" });
  await ctl("payments", { slug: "store-fashion", mode: "not_configured" });
  r = await post(cart());
  assert.equal(r.status, 409);
  assert.deepEqual(await msg(r), { code: "payments_not_configured", message: "This shop is not set up to take payments yet." });
  await ctl("payments", { slug: "store-fashion", mode: "test_mode" });
  assert.equal((await msg(await post(cart()))).code, "payments_test_mode");
});

test("the API's own rate limit (6 a minute) comes through as 429 with Retry-After", async () => {
  await ctl("payments", { slug: "store-fashion", mode: "ok" });
  let last: Response | null = null;
  for (let i = 0; i < 7; i++) {
    (globalThis as unknown as { __lsCheckoutLimits?: unknown }).__lsCheckoutLimits = undefined; // isolate: this asserts the API's limit, not the renderer's
    last = await post(cart());
  }
  assert.equal(last!.status, 429);
  assert.equal(last!.headers.get("retry-after"), "60");
});

test("the renderer's own per-visitor limit answers 429 before the API is asked", async () => {
  const seen: number[] = [];
  for (let i = 0; i < 12; i++) seen.push((await post({ items: "x" })).status); // a body that is not a cart never reaches the limiter or the API
  assert.ok(seen.every((s) => s === 422), "refused before it costs anything");
  const lim = (await import("./rate-limit")).checkoutLimits();
  for (let i = 0; i < 12; i++) lim.create.hit(`${HOST}|127.0.0.1`);
  const r = await post(cart());
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get("retry-after")) >= 1);
});

test("a cross-site post, a non-JSON post and an oversized post are refused", async () => {
  assert.equal((await post(cart(), { "sec-fetch-site": "cross-site", origin: "https://evil.test" })).status, 403);
  assert.equal((await post(cart(), { "content-type": "text/plain" })).status, 415);
  assert.equal((await post("x".repeat(20_000))).status, 413);
  assert.equal((await post("{not json")).status, 422);
});

test("the visitor's IP only comes from the operator's header: a forged one is not used, and production without one refuses", async () => {
  const prod = process.env.NODE_ENV;
  Object.assign(process.env, { NODE_ENV: "production" });
  try {
    const r = await post(cart(), { "x-forwarded-for": "198.51.100.9", "x-luran-client-ip": "198.51.100.9" });
    assert.equal(r.status, 503, "RENDERER_CLIENT_IP_HEADER is unset: refuse rather than guess");
  } finally {
    Object.assign(process.env, { NODE_ENV: prod });
  }
  process.env.RENDERER_CLIENT_IP_HEADER = "x-real-ip";
  try {
    assert.equal((await post(cart())).status, 400, "header missing");
    assert.equal((await post(cart(), { "x-real-ip": "203.0.113.7" })).status, 201);
  } finally {
    delete process.env.RENDERER_CLIENT_IP_HEADER;
  }
});

test("status: one order's state, the buyer's name dropped; unknown, malformed and other hosts' references are the same 404", async () => {
  const ref = ((await (await post(cart())).json()) as { reference: string }).reference;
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
  await ctl("payments", { slug: "store-fashion", mode: "ok" });
  const ok = await post(cart());
  const ref = ((await ok.json()) as { reference: string }).reference;
  await status(ref);
  await ctl("payments", { slug: "store-fashion", mode: "not_configured" });
  const bodies = [await (await post(cart())).text(), await (await post({ ...cart(), buyer: { ...BUYER, name: "" } })).text(), await (await status(ref)).text()];
  await ctl("state", { slug: "store-fashion", state: "down" });
  const all = logs.join("\n") + bodies.join("\n");
  for (const secret of [BUYER.name, BUYER.phone, BUYER.email, BUYER.address, BUYER.note, KEY, ref]) assert.ok(!logs.join("\n").includes(secret), `a log line contains ${secret.slice(0, 6)}...`);
  assert.ok(!all.includes(KEY), "the renderer key is never in a response");
  assert.ok(!bodies.join("\n").includes(BUYER.email));
  await ctl("state", { slug: "store-fashion", state: "published" });
});
