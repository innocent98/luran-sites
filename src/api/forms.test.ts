import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { clientIp, idempotencyKey, mapUpstream, readCapped, sameOrigin } from "./forms";
import { createMockApi } from "./mock-server";

const H = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });

test("clientIp: only the configured header, only a single valid IP, nothing else is consulted", () => {
  const cf = { NODE_ENV: "production", RENDERER_CLIENT_IP_HEADER: "cf-connecting-ip" };
  assert.deepEqual(clientIp(H({ "cf-connecting-ip": "203.0.113.7" }), cf), { ok: true, ip: "203.0.113.7" });
  assert.deepEqual(clientIp(H({ "cf-connecting-ip": " 2001:db8::1 " }), cf), { ok: true, ip: "2001:db8::1" });
  assert.deepEqual(clientIp(H({ "x-real-ip": "198.51.100.1" }), { NODE_ENV: "production", RENDERER_CLIENT_IP_HEADER: "X-Real-IP" }), { ok: true, ip: "198.51.100.1" }, "header name is case-insensitive");
  // other headers never count, however plausible: they are what a visitor can forge
  const forged = H({ "x-forwarded-for": "198.51.100.9", "x-real-ip": "198.51.100.9", "x-luran-client-ip": "198.51.100.9", forwarded: "for=198.51.100.9" });
  assert.deepEqual(clientIp(forged, cf), { ok: false, status: 400, reason: "header cf-connecting-ip is missing" });
  // not a single IP: refuse (400), never "take the first" or "strip the port"
  for (const bad of ["unknown", "999.1.1.1", "evil.example", "1.2.3.4, 5.6.7.8", "1.2.3.4:5555", "[::1]:80", "1.2.3.4; x", "1.2.3.4 5.6.7.8"]) {
    const r = clientIp(H({ "cf-connecting-ip": bad }), cf);
    assert.ok(!r.ok && r.status === 400, bad);
  }
  // production without the env: the route refuses to run, whatever headers are present
  assert.deepEqual(clientIp(forged, { NODE_ENV: "production" }), { ok: false, status: 503, reason: "RENDERER_CLIENT_IP_HEADER is not set" });
  assert.deepEqual(clientIp(forged, { NODE_ENV: "production", RENDERER_CLIENT_IP_HEADER: "  " }), { ok: false, status: 503, reason: "RENDERER_CLIENT_IP_HEADER is not set" });
  // a nonsense header name is a configuration error, not a visitor error
  const nonsense = clientIp(H({}), { NODE_ENV: "production", RENDERER_CLIENT_IP_HEADER: "x real\nip" });
  assert.ok(!nonsense.ok && nonsense.status === 503);
  // development and test: the documented fallback is the loopback address, and only when the env is unset
  assert.deepEqual(clientIp(forged, { NODE_ENV: "development" }), { ok: true, ip: "127.0.0.1" });
  assert.deepEqual(clientIp(forged, {}), { ok: true, ip: "127.0.0.1" });
  assert.ok(!clientIp(H({}), { NODE_ENV: "development", RENDERER_CLIENT_IP_HEADER: "x-real-ip" }).ok, "once configured, dev is as strict as production");
});

test("readCapped never holds more than the cap", async () => {
  const mk = (body: BodyInit | null, headers: Record<string, string> = {}) => new Request("https://x.test/", { method: "POST", body, headers });
  assert.equal(await readCapped(mk("hello"), 16), "hello");
  assert.equal(await readCapped(mk("x".repeat(17)), 16), null, "over the cap");
  assert.equal(await readCapped(mk("x", { "content-length": "99999" }), 16), null, "declared length over the cap is refused unread");
  const stream = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(8)); } });
  assert.equal(await readCapped(new Request("https://x.test/", { method: "POST", body: stream, duplex: "half" } as RequestInit), 64), null, "an endless stream is cancelled at the cap");
  assert.equal(await readCapped(mk(null), 16), "");
});

test("idempotencyKey and sameOrigin", () => {
  assert.equal(idempotencyKey("3f2b9c1e-7a54-4c1d-9a0e-5d2f8c6b1a77"), "3f2b9c1e-7a54-4c1d-9a0e-5d2f8c6b1a77");
  for (const bad of [null, "", "short", "has space in it 12345", "x".repeat(121), "a/b/c/d/e/f/g/h"]) assert.equal(idempotencyKey(bad), null, String(bad));
  assert.ok(sameOrigin(H({ "sec-fetch-site": "same-origin", origin: "https://glow.sites.test" }), "glow.sites.test"));
  assert.ok(sameOrigin(H({ origin: "https://glow.sites.test:443" }), "glow.sites.test"));
  assert.ok(!sameOrigin(H({ "sec-fetch-site": "cross-site", origin: "https://glow.sites.test" }), "glow.sites.test"));
  assert.ok(!sameOrigin(H({ origin: "https://evil.example" }), "glow.sites.test"));
  // scheme and port on a real host
  assert.ok(sameOrigin(H({ origin: "https://shop.example.com" }), "shop.example.com"));
  assert.ok(sameOrigin(H({ origin: "https://shop.example.com:443" }), "shop.example.com"));
  assert.ok(!sameOrigin(H({ origin: "http://shop.example.com" }), "shop.example.com"), "http page is not the https site");
  assert.ok(!sameOrigin(H({ origin: "https://shop.example.com:8443" }), "shop.example.com"), "another port is another origin");
  assert.ok(!sameOrigin(H({ origin: "https://evil.example@shop.example.com.evil.example" }), "shop.example.com"));
  // development hosts keep working over http and with a port
  assert.ok(sameOrigin(H({ origin: "http://glow.localhost:3100" }), "glow.localhost"));
  assert.ok(sameOrigin(H({ origin: "http://localhost:3100" }), "localhost"));
  assert.ok(!sameOrigin(H({ origin: "ftp://glow.localhost" }), "glow.localhost"));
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
  process.env.RENDERER_CLIENT_IP_HEADER = "x-real-ip";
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
  await fetch(`http://127.0.0.1:${(api.server.address() as { port: number }).port}/__mock/reset-limits`, { method: "POST", body: "{}" }); // like the API, spam counts against the visitor's minute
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
  const noIp = await post(GOOD, { headers: { "x-real-ip": "", "x-forwarded-for": "198.51.100.9" } });
  assert.equal(noIp.status, 400, "the configured header is missing: 400, the forwarded-for chain is not consulted");
  assert.equal((await noIp.json()).error.code, "invalid_request");
  assert.equal((await post(GOOD, { headers: { "x-real-ip": "1.2.3.4, 5.6.7.8" } })).status, 400, "a list is not a single IP");
  const unset = process.env.RENDERER_CLIENT_IP_HEADER;
  delete process.env.RENDERER_CLIENT_IP_HEADER;
  try {
    const refused = await post(GOOD, { headers: { "x-real-ip": "203.0.113.50", "x-forwarded-for": "203.0.113.50" } });
    assert.equal(refused.status, 503, "production without RENDERER_CLIENT_IP_HEADER: refuse rather than guess");
    assert.equal(refused.headers.get("retry-after"), "60");
  } finally {
    process.env.RENDERER_CLIENT_IP_HEADER = unset;
  }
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
