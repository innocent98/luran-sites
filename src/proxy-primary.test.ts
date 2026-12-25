import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { createMockApi } from "./api/mock-server";

// A published site whose primary host is another name (the mock's `moved-demo`): a normal visit is 308'd to it. A preview request,
// must never be: a client that follows a 308 (the QA worker's browser) would be sent to a name the customer controls. It is served in
// place instead.
let proxy: (req: NextRequest) => Promise<Response>;
let stop: () => void;
before(async () => {
  const api = createMockApi({ domain: "sites.test" });
  const port = await api.listen();
  stop = () => api.server.close();
  Object.assign(process.env, { SITES_SOURCE: "api", LURAN_API_BASE: `http://127.0.0.1:${port}/api/v1`, RENDERER_KEY: "mock-renderer-key", SITES_DOMAIN: "sites.test", NODE_ENV: "production" });
  ({ proxy } = await import("./proxy"));
});
after(() => stop?.());

const host = "moved-demo.sites.test";
const call = (path: string, extra: Record<string, string> = {}) => proxy(new NextRequest(`https://${host}${path}`, { headers: { host, ...extra } }));

test("a normal visit to an alias of a site with a primary host is redirected there", async () => {
  const r = await call("/about?x=1");
  assert.equal(r.status, 308);
  assert.equal(r.headers.get("location"), "https://www.moved-demo.example/about?x=1");
  assert.equal(r.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'", "a redirect is never a document");
});

test("the redirect is cacheable for a minute only, so renaming an address back cannot loop in a visitor's browser", async () => {
  const r = await call("/");
  assert.equal(r.status, 308);
  assert.equal(r.headers.get("cache-control"), "public, max-age=60");
});

test("a form post to the old address is redirected with 308, which keeps the method", async () => {
  const r = await proxy(new NextRequest(`https://${host}/contact`, { method: "POST", headers: { host } }));
  assert.equal(r.status, 308);
  assert.equal(r.headers.get("location"), "https://www.moved-demo.example/contact");
});

test("a preview request is never redirected to the primary host", async () => {
  const cases: [string, Response][] = [
    ["preview=1", await call("/about?preview=1")],
    ["preview=1 in an iframe", await call("/about?preview=1", { "sec-fetch-dest": "iframe" })],
    ["a browser document load", await call("/about?preview=1", { "sec-fetch-dest": "document" })],
  ];
  for (const [label, r] of cases) {
    assert.notEqual(r.status, 308, `${label}: no redirect`);
    assert.equal(r.headers.get("location"), null, `${label}: no Location header`);
    assert.match(r.headers.get("x-middleware-rewrite") ?? "", /\/t\/moved-demo\.sites\.test\/about/, `${label}: served in place`);
  }
});
