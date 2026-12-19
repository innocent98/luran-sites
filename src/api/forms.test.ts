import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { clientIp, idempotencyKey, mapUpstream, sameOrigin } from "./forms";
import { createMockApi } from "./mock-server";

const H = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });

test("clientIp: only the configured edge header, validated, right-most trusted hop", () => {
  const prod = { NODE_ENV: "production" };
  assert.equal(clientIp(H({ "x-real-ip": "203.0.113.7" }), prod), "203.0.113.7");
  assert.equal(clientIp(H({ "x-real-ip": "2001:db8::1" }), prod), "2001:db8::1");
  // a header the browser could set is ignored unless it is the configured one
  assert.equal(clientIp(H({ "x-forwarded-for": "198.51.100.9", "x-luran-client-ip": "198.51.100.9" }), prod), null);
  // XFF: the entry our edge appended (default 1 hop from the right), never the client-supplied left part
  const xff = { ...prod, RENDERER_CLIENT_IP_HEADER: "x-forwarded-for" };
  assert.equal(clientIp(H({ "x-forwarded-for": "10.9.9.9, 203.0.113.7" }), xff), "203.0.113.7");
  assert.equal(clientIp(H({ "x-forwarded-for": "10.9.9.9, 203.0.113.7, 192.0.2.1" }), { ...xff, RENDERER_TRUSTED_PROXY_HOPS: "2" }), "203.0.113.7");
  assert.equal(clientIp(H({ "x-forwarded-for": "203.0.113.7:5555" }), xff), "203.0.113.7");
  assert.equal(clientIp(H({ "x-forwarded-for": "[2001:db8::1]:443" }), xff), "2001:db8::1");
  for (const bad of ["unknown", "999.1.1.1", "evil.example", "1.2.3.4; drop table", ""]) assert.equal(clientIp(H({ "x-real-ip": bad }), prod), null, bad);
  assert.equal(clientIp(H({}), prod), null, "no header in production: refuse");
  assert.equal(clientIp(H({}), { NODE_ENV: "development" }), "127.0.0.1", "local dev has no edge");
});

test("idempotencyKey and sameOrigin", () => {
  assert.equal(idempotencyKey("3f2b9c1e-7a54-4c1d-9a0e-5d2f8c6b1a77"), "3f2b9c1e-7a54-4c1d-9a0e-5d2f8c6b1a77");
  for (const bad of [null, "", "short", "has space in it 12345", "x".repeat(121), "a/b/c/d/e/f/g/h"]) assert.equal(idempotencyKey(bad), null, String(bad));
  assert.ok(sameOrigin(H({ "sec-fetch-site": "same-origin", origin: "https://glow.sites.test" }), "glow.sites.test"));
  assert.ok(sameOrigin(H({ origin: "https://glow.sites.test:443" }), "glow.sites.test"));
  assert.ok(!sameOrigin(H({ "sec-fetch-site": "cross-site", origin: "https://glow.sites.test" }), "glow.sites.test"));
  assert.ok(!sameOrigin(H({ origin: "https://evil.example" }), "glow.sites.test"));
  assert.ok(!sameOrigin(H({ origin: "null" }), "glow.sites.test"));
  assert.ok(!sameOrigin(H({}), "glow.sites.test"), "no browser evidence at all: refuse");
});

test("mapUpstream passes only documented shapes", () => {
  assert.deepEqual(mapUpstream(202, { status: "received", message: "Thanks" }, null), { status: 202, body: { status: "received", message: "Thanks" } });
  const v = mapUpstream(422, { error: { code: "validation_failed", message: "x", details: { fields: { email: "invalid_email", "<script>": "required", name: "<b>x</b>" } } } }, null);
  assert.equal(v.status, 422);
  assert.deepEqual((v.body as { error: { details: unknown } }).error.details, { fields: { email: "invalid_email" } });
  const r = mapUpstream(429, { error: { code: "rate_limited", message: "x", details: { retryAfterSeconds: 300 } } }, "120");
  assert.equal(r.status, 429);
  assert.equal(r.retryAfter, "120");
  assert.equal(mapUpstream(429, { error: { code: "rate_limited" } }, null).retryAfter, "300");
  assert.equal(mapUpstream(404, { error: { code: "collection_not_found" } }, null).status, 404);
  for (const [st, body] of [[500, { stack: "Traceback ..." }], [200, { status: "received" }], [400, { error: { code: "invalid_request", message: "X-Luran-Client-Ip must be..." } }], [401, null], [202, { status: "received" }]] as const) {
    const m = mapUpstream(st, body, null);
    assert.equal(m.status, 502, `${st} ${JSON.stringify(body)}`);
    assert.ok(!JSON.stringify(m.body).includes("Traceback") && !JSON.stringify(m.body).includes("Luran-Client-Ip"));
  }
});

// ---------------------------------------------------------------- the route against the mock API

let api: ReturnType<typeof createMockApi>;
let POST: (req: Request, ctx: { params: Promise<{ host: string; key: string }> }) => Promise<Response>;
const HOST = "glow-salon.localhost";

before(async () => {
  api = createMockApi({ port: 0, key: "k", domain: "localhost" });
  const port = await api.listen();
  Object.assign(process.env, { SITES_SOURCE: "api", LURAN_API_BASE: `http://127.0.0.1:${port}/api/v1`, RENDERER_KEY: "k", SITES_DOMAIN: "localhost", NODE_ENV: "production" });
  delete process.env.RENDERER_CLIENT_IP_HEADER;
  ({ POST } = await import("@/app/f/[host]/[key]/route"));
});
after(() => api.server.close());

const GOOD = { fields: { name: "Ada Test", phone: "08012345678", service: "Silk press", date: "2026-12-30" }, hp: "", startedAt: "2026-12-01T10:00:00Z", page: "/" };
const IDEM = "3f2b9c1e-7a54-4c1d-9a0e-5d2f8c6b1a77";
function post(body: unknown, over: { host?: string; key?: string; headers?: Record<string, string>; raw?: string } = {}) {
  const host = over.host ?? HOST;
  const headers = { "content-type": "application/json", "sec-fetch-site": "same-origin", origin: `https://${host}`, "x-real-ip": "203.0.113.50", ...over.headers };
  return POST(new Request(`https://${host}/_luran/forms/${over.key ?? "booking"}`, { method: "POST", headers, body: over.raw ?? JSON.stringify(body) }), { params: Promise.resolve({ host, key: over.key ?? "booking" }) });
}
const entries = async () => (await fetch(`http://127.0.0.1:${(api.server.address() as { port: number }).port}/__mock/entries`)).json() as Promise<{ ip: string; host: string; key: string; fields: Record<string, unknown> }[]>;

test("route: a good submission is 202, no-store, and the API got the real IP and host, not client-supplied ones", async () => {
  await fetch(`http://127.0.0.1:${(api.server.address() as { port: number }).port}/__mock/reset-limits`, { method: "POST", body: "{}" });
  const r = await post(GOOD, { headers: { "x-luran-client-ip": "198.51.100.99", "x-luran-host": "evil.example", "idempotency-key": IDEM } });
  assert.equal(r.status, 202);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const body = await r.json();
  assert.equal(body.status, "received");
  assert.match(body.message, /confirm on WhatsApp/);
  const stored = (await entries()).at(-1)!;
  assert.equal(stored.ip, "203.0.113.50");
  assert.equal(stored.host, HOST);
  assert.equal(stored.key, "booking");
});

test("route: the same idempotency key is one entry, a new key is a second", async () => {
  const before = (await entries()).length;
  await post(GOOD, { headers: { "idempotency-key": IDEM } });
  await post(GOOD, { headers: { "idempotency-key": IDEM } });
  assert.equal((await entries()).length, before, "retry of the same view stores nothing new");
  await post(GOOD, { headers: { "idempotency-key": "another-view-key-0001" } });
  assert.equal((await entries()).length, before + 1);
});

test("route: spam signals look accepted and store nothing", async () => {
  const n = (await entries()).length;
  assert.equal((await post({ ...GOOD, hp: "http://spam.example" })).status, 202);
  assert.equal((await post({ ...GOOD, startedAt: new Date().toISOString() })).status, 202, "too fast");
  assert.equal((await entries()).length, n);
});

test("route: validation errors map to field codes", async () => {
  const r = await post({ fields: { name: "", phone: "abc", service: "Haircut", date: "tomorrow" }, hp: "" });
  assert.equal(r.status, 422);
  assert.deepEqual((await r.json()).error.details.fields, { name: "required", phone: "invalid_phone", service: "invalid_choice", date: "invalid_date" });
});

test("route: over the limit is 429 with Retry-After and a visitor-safe message", async () => {
  await fetch(`http://127.0.0.1:${(api.server.address() as { port: number }).port}/__mock/reset-limits`, { method: "POST", body: "{}" });
  let last!: Response;
  for (let i = 0; i < 6; i++) last = await post(GOOD, { headers: { "idempotency-key": `limit-test-key-${i}-xxxx` } });
  assert.equal(last.status, 429);
  assert.equal(last.headers.get("retry-after"), "60");
  assert.equal(last.headers.get("cache-control"), "no-store");
  assert.equal((await last.json()).error.code, "rate_limited");
});

test("route: refusals before the API is called", async () => {
  const n = api.stats.entries;
  assert.equal((await post(GOOD, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await post(GOOD, { headers: { origin: "https://evil.example", "sec-fetch-site": "" } })).status, 403);
  assert.equal((await post(GOOD, { headers: { "content-type": "text/plain" } })).status, 415);
  assert.equal((await post(null, { raw: "x".repeat(17 * 1024) })).status, 413);
  assert.equal((await post(null, { raw: "{not json" })).status, 422);
  assert.equal((await post({ nofields: 1 })).status, 422);
  assert.equal((await post(GOOD, { key: "Bad Key" })).status, 404);
  const noIp = await post(GOOD, { headers: { "x-real-ip": "" } });
  assert.equal(noIp.status, 503, "no trusted client IP in production: refuse rather than guess");
  assert.equal(noIp.headers.get("retry-after"), "60");
  assert.equal(api.stats.entries, n, "none of these reached the API");
});

test("route: unknown form, unknown or unpublished host are 404, an API outage is 503", async () => {
  assert.equal((await post(GOOD, { key: "nope" })).status, 404);
  assert.equal((await post(GOOD, { host: "nobody.localhost" })).status, 404);
  assert.equal((await post(GOOD, { host: "unpublished-demo.localhost" })).status, 404);
  assert.equal((await post(GOOD, { host: "suspended-abuse-demo.localhost" })).status, 404);
  const base = process.env.LURAN_API_BASE;
  process.env.LURAN_API_BASE = "http://127.0.0.1:1/api/v1";
  try {
    const r = await post(GOOD, { host: "glow-salon.localhost", headers: { "x-real-ip": "203.0.113.51" } });
    assert.ok([503].includes(r.status), `API down gives 503 (got ${r.status})`);
  } finally {
    process.env.LURAN_API_BASE = base;
  }
});

test("mock API itself enforces the required headers (400) and the site's host (404)", async () => {
  const port = (api.server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/api/v1/public/sites/site_glow-salon/collections/booking/entries`;
  const call = (h: Record<string, string>) => fetch(url, { method: "POST", headers: { "x-renderer-key": "k", "content-type": "application/json", ...h }, body: JSON.stringify(GOOD) });
  assert.equal((await call({ "x-luran-host": HOST })).status, 400, "client ip missing");
  assert.equal((await call({ "x-luran-host": HOST, "x-luran-client-ip": "not-an-ip" })).status, 400, "client ip invalid");
  assert.equal((await call({ "x-luran-client-ip": "203.0.113.5" })).status, 400, "host missing");
  assert.equal((await call({ "x-luran-client-ip": "203.0.113.5", "x-luran-host": "evil.example.com" })).status, 404, "not the site's host");
  assert.equal((await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
});
