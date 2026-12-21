// Run: npx tsx --test src/proxy-checkout.test.ts
// The proxy's routing of paying: the tenant is the Host header, only live bundle sites take part, methods are pinned, and the
// return page is never cacheable and never sends a Referer.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { createMockApi } from "./api/mock-server";

let proxy: (req: NextRequest) => Promise<Response>;
let api: ReturnType<typeof createMockApi>;
before(async () => {
  api = createMockApi({ port: 0, key: "k", domain: "sites.test", partsHash: "0123456789ab" });
  const port = await api.listen();
  Object.assign(process.env, { SITES_SOURCE: "api", LURAN_API_BASE: `http://127.0.0.1:${port}/api/v1`, RENDERER_KEY: "k", SITES_DOMAIN: "sites.test", NODE_ENV: "production" });
  delete process.env.LURAN_WIDGET_CHAT_ORIGIN;
  ({ proxy } = await import("./proxy"));
});
after(() => api.server.close());

const STORE = "store-fashion.sites.test";
const call = (path: string, method = "GET", host = STORE, extra: Record<string, string> = {}) => proxy(new NextRequest(`https://${host}${path}`, { method, headers: { host, ...extra } }));
const rewrite = (r: Response) => r.headers.get("x-middleware-rewrite") ?? "";

test("POST /_luran/checkout rewrites to the internal handler with THIS host, whatever else the request says", async () => {
  const r = await call("/_luran/checkout", "POST");
  assert.ok(rewrite(r).endsWith(`/lsb/checkout/${STORE}`), rewrite(r));
  assert.equal(r.headers.get("cache-control"), "no-store");
  const sneaky = await call("/_luran/checkout?host=evil.sites.test", "POST", STORE, { "x-forwarded-host": "evil.sites.test", "x-luran-host": "evil.sites.test" });
  assert.ok(rewrite(sneaky).endsWith(`/lsb/checkout/${STORE}`), "the query and other headers do not choose the tenant");
  assert.ok(!rewrite(sneaky).includes("evil"));
});

test("status keeps its query for the handler; the return page does NOT (the reference stays in the browser)", async () => {
  const s = await call("/_luran/checkout/status?reference=lo-abcdef12", "GET");
  assert.ok(rewrite(s).endsWith(`/lsb/checkout-status/${STORE}?reference=lo-abcdef12`), rewrite(s));
  const p = await call("/_luran/checkout/return?reference=lo-abcdef12&trxref=lo-abcdef12", "GET");
  assert.ok(rewrite(p).endsWith(`/lsb/checkout-return/${STORE}`), rewrite(p));
  assert.ok(!rewrite(p).includes("lo-abcdef12"));
});

test("config rewrites to the internal handler with THIS host; GET only", async () => {
  const r = await call("/_luran/checkout/config?host=evil.sites.test", "GET", STORE, { "x-forwarded-host": "evil.sites.test" });
  assert.ok(rewrite(r).endsWith(`/lsb/checkout-config/${STORE}`), rewrite(r));
  assert.ok(!rewrite(r).includes("evil"));
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal((await call("/_luran/checkout/config", "POST")).status, 405);
  assert.equal((await call("/_luran/checkout/config", "GET", "glow-salon.sites.test")).status, 404, "a spec site has no checkout");
});

test("the return page: no Referer, never cached, never indexed, under the pinned bundle CSP", async () => {
  const p = await call("/_luran/checkout/return?reference=lo-abcdef12");
  assert.equal(p.headers.get("referrer-policy"), "no-referrer");
  assert.equal(p.headers.get("cache-control"), "private, no-store");
  assert.match(p.headers.get("x-robots-tag") ?? "", /noindex/);
  assert.ok(p.headers.get("content-security-policy")!.startsWith("default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com"));
  assert.match(p.headers.get("content-security-policy")!, /form-action 'self'/);
  assert.match(p.headers.get("content-security-policy")!, /connect-src 'self'/);
  assert.equal(p.headers.get("x-frame-options"), "DENY");
});

test("methods are pinned: POST for checkout, GET for status and return", async () => {
  for (const [path, method] of [["/_luran/checkout", "GET"], ["/_luran/checkout", "PUT"], ["/_luran/checkout/status", "POST"], ["/_luran/checkout/return", "POST"], ["/_luran/checkout/return", "DELETE"]] as const) {
    const r = await call(path, method);
    assert.equal(r.status, 405, `${method} ${path}`);
    assert.ok(!rewrite(r));
  }
});

test("only a live bundle site takes part: a spec site, an unpublished one and an unknown host are a JSON 404", async () => {
  for (const host of ["glow-salon.sites.test", "unpublished-demo.sites.test", "nobody.sites.test"]) {
    for (const [path, method] of [["/_luran/checkout", "POST"], ["/_luran/checkout/status?reference=lo-abcdef12", "GET"], ["/_luran/checkout/return", "GET"]] as const) {
      const r = await call(path, method, host);
      assert.equal(r.status, 404, `${host} ${path}`);
      assert.ok(!rewrite(r));
    }
  }
});

test("other paths under /_luran/checkout are not claimed", async () => {
  for (const p of ["/_luran/checkout/other", "/_luran/checkout/", "/_luran/checkoutx", "/_luran/checkout/return/x", "/_luran/checkout/status/x"]) {
    const r = await call(p, "GET");
    assert.equal(r.status, 404, p);
    assert.ok(!rewrite(r), p);
  }
});

test("the internal prefixes stay unreachable", async () => {
  for (const p of ["/lsb/checkout/store-fashion.sites.test", "/lsb/checkout-status/x", "/lsb/checkout-return/x"]) assert.equal((await call(p, "POST")).status, 404, p);
});
