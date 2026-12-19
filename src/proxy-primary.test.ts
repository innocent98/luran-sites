import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { createMockApi } from "./api/mock-server";

// A published site whose primary host is another name (the mock's `moved-demo`): a normal visit is 308'd to it. A preview request,
// or the QA worker, must never be: a headless browser would follow the redirect by itself, carrying its secret, to a name the
// customer controls. They are served in place instead.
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
});

test("a preview request or the QA worker is never redirected to the primary host", async () => {
  const cases: [string, Response][] = [
    ["preview=1", await call("/about?preview=1")],
    ["preview=1 in an iframe", await call("/about?preview=1", { "sec-fetch-dest": "iframe" })],
    ["X-Luran-Qa alone", await call("/about", { "x-luran-qa": "anything-at-all" })],
    ["QA worker loading a draft", await call("/about?preview=1", { "sec-fetch-dest": "document", "x-luran-qa": "anything-at-all" })],
  ];
  for (const [label, r] of cases) {
    assert.notEqual(r.status, 308, `${label}: no redirect`);
    assert.equal(r.headers.get("location"), null, `${label}: no Location header`);
    assert.match(r.headers.get("x-middleware-rewrite") ?? "", /\/t\/moved-demo\.sites\.test\/about/, `${label}: served in place`);
  }
});
