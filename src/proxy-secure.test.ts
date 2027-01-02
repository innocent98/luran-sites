// Run: npx tsx --test src/proxy-secure.test.ts
// The secure address (`<slug>--secure.<sites domain>`, `secure.<customer domain>`): what answers there, with which headers, and that
// no public host changes. Against the mock Luran API.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { createMockApi } from "./api/mock-server";
import { secureHeaders } from "./secure/headers";

let proxy: (req: NextRequest) => Promise<Response>;
let config: { matcher: unknown };
let client: typeof import("./api/client");
let cssRoute: (req: Request, ctx: { params: Promise<{ host: string; file: string }> }) => Promise<Response>;
let api: ReturnType<typeof createMockApi>;
before(async () => {
  api = createMockApi({ port: 0, key: "k", domain: "sites.test", partsHash: "0123456789ab" });
  const port = await api.listen();
  Object.assign(process.env, { SITES_SOURCE: "api", LURAN_API_BASE: `http://127.0.0.1:${port}/api/v1`, RENDERER_KEY: "k", SITES_DOMAIN: "sites.test", NODE_ENV: "production" });
  delete process.env.SITES_INSECURE_ORIGIN;
  ({ proxy, config } = await import("./proxy"));
  client = await import("./api/client");
  ({ GET: cssRoute } = await import("./app/lsb/secure-css/[host]/[file]/route"));
});
after(() => api.server.close());
beforeEach(() => client.clearGate());

const SECURE = "store-fashion--secure.sites.test";
const PUBLIC = "store-fashion.sites.test";
const call = (path: string, host = SECURE, method = "GET", extra: Record<string, string> = {}) => proxy(new NextRequest(`https://${host}${path}`, { method, headers: { host, ...extra } }));
const rewrite = (r: Response) => r.headers.get("x-middleware-rewrite") ?? "";
const assertSecure = (r: Response, label = "") => {
  for (const [k, v] of Object.entries(secureHeaders())) assert.equal(r.headers.get(k), v, `${label} ${k}`);
};
const CSS = "/_luran/secure.0123456789ab.css";

test("checkout (GET and POST) rewrites to the secure checkout route of THIS host, with the query", async () => {
  for (const method of ["GET", "HEAD", "POST"]) {
    const r = await call("/_luran/checkout?items=abc:1", SECURE, method);
    assert.ok(rewrite(r).endsWith(`/lsb/secure-checkout/${SECURE}?items=abc:1`), `${method} ${rewrite(r)}`);
    assertSecure(r, method);
  }
  const sneaky = await call("/_luran/checkout?host=evil.sites.test&pt=secret.token.x", SECURE, "GET", { "x-forwarded-host": "evil.sites.test" });
  assert.ok(rewrite(sneaky).includes(`/lsb/secure-checkout/${SECURE}?`), rewrite(sneaky));
  assert.ok(!rewrite(sneaky).includes("pt="), "a preview token goes nowhere");
  assert.equal(sneaky.headers.get("set-cookie"), null);
});

test("the return page rewrites with its reference; GET only", async () => {
  const r = await call("/_luran/checkout/return?reference=lo-abcdef12");
  assert.ok(rewrite(r).endsWith(`/lsb/secure-return/${SECURE}?reference=lo-abcdef12`), rewrite(r));
  assertSecure(r);
  const post = await call("/_luran/checkout/return", SECURE, "POST");
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  assert.ok(!rewrite(post));
  const put = await call("/_luran/checkout", SECURE, "PUT");
  assert.equal(put.status, 405);
  assert.equal(put.headers.get("allow"), "GET, HEAD, POST");
  assertSecure(put);
});

test("the stylesheet rewrites to its route", async () => {
  const r = await call(CSS);
  assert.ok(rewrite(r).endsWith(`/lsb/secure-css/${SECURE}/secure.0123456789ab.css`), rewrite(r));
  assertSecure(r);
  assert.equal((await call(CSS, SECURE, "POST")).status, 405);
});

test("/ redirects (303) to the public site and drops the query", async () => {
  for (const path of ["/", "/?items=x&pt=a.b.c&preview=1"]) {
    const r = await call(path);
    assert.equal(r.status, 303, path);
    assert.equal(r.headers.get("location"), `https://${PUBLIC}/`);
    assert.equal(r.headers.get("set-cookie"), null);
    assert.match(r.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
    assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  }
  assertSecure(await call("/"));
});

test("every other path is a 404: no bundle, preview, form, widget or data, and never a 308", async () => {
  const paths = [
    "/shop", "/about", "/index.html", "/favicon.ico", "/robots.txt", "/sitemap.xml", "/api/health", "/__editor/x",
    "/_luran/forms/contact", "/_luran/forms/contact/start", "/_luran/widget.js", "/_luran/widget-init.js",
    "/_luran/widget-api/widget/public/config/tenant123456", "/_luran/data/products", "/_luran/site.0123456789ab.css",
    "/_luran/site.0123456789ab.js", "/_luran/parts.0123456789ab.js", "/_luran/preview-bridge.js",
    "/_luran/checkout/config", "/_luran/checkout/status", "/_luran/checkout/", "/_luran/checkoutx",
    "/_luran/secure.css", "/_luran/secure.ABCDEF012345.css", "/_luran/secure.0123456789ab.js",
    "/assets/glow-salon/hero.svg", "/fonts/figtree.bbfeb248.css", "/_next/static/chunks/main.js", "/_next/image",
  ];
  for (const p of paths) {
    for (const [method, q] of [["GET", ""], ["GET", "?preview=1"], ["POST", ""]] as const) {
      const r = await call(p + q, SECURE, method, { "sec-fetch-dest": "iframe" });
      assert.equal(r.status, 404, `${method} ${p}${q}`);
      assert.ok(!rewrite(r), `${method} ${p}${q}`);
      assert.equal(r.headers.get("location"), null);
      assert.match(r.headers.get("content-security-policy")!, /default-src 'none'.*frame-ancestors 'none'/);
    }
  }
});

test("internal prefixes stay unreachable on a secure host, under the secure headers", async () => {
  for (const host of [SECURE, "secure.moved-demo.example", "nobody--secure.sites.test"])
    for (const p of [`/lsb/secure-checkout/${SECURE}`, `/lsb/secure-css/${SECURE}/x.css`, "/lsb", "/t/x", "/p/x", "/f/x"])
      for (const method of ["GET", "POST"]) {
        const r = await call(p, host, method);
        assert.equal(r.status, 404, `${method} ${host}${p}`);
        assert.ok(!rewrite(r));
        assertSecure(r, `${method} ${host}${p}`);
      }
});

test("internal prefixes stay unreachable on every other host too", async () => {
  // A public site, a website whose own name starts with `secure`, an unknown `secure.` name and the renderer's own host.
  for (const host of [PUBLIC, "secure.com.ng", "secure.nobody.example", "sites.test"])
    for (const p of [`/lsb/doc/${PUBLIC}`, "/lsb", "/t/x", "/p/x", "/f/x"]) {
      const r = await call(p, host);
      assert.equal(r.status, 404, `${host}${p}`);
      assert.ok(!rewrite(r), `${host}${p}`);
      assert.equal(r.headers.get("x-middleware-next"), null, `${host}${p}`);
    }
});

test("a custom-domain secure host works, and `/` goes to the site's own public name", async () => {
  const host = "secure.moved-demo.example";
  const r = await call("/_luran/checkout", host);
  assert.ok(rewrite(r).endsWith(`/lsb/secure-checkout/${host}`), rewrite(r));
  const home = await call("/", host);
  assert.equal(home.status, 303);
  assert.equal(home.headers.get("location"), "https://www.moved-demo.example/");
});

test("a site with a primary host is never 308'd on its secure address", async () => {
  const host = "moved-demo--secure.sites.test";
  assert.equal((await call("/about", host)).status, 404);
  assert.equal((await call("/", host)).status, 303);
});

test("an unknown `--secure` host is 404 on every path, and is never looked up as a website", async () => {
  const before = api.stats.byHost;
  for (const host of ["nobody--secure.sites.test", "nobody--secure.shop.example"])
    for (const p of ["/", "/about", "/_luran/checkout", "/_luran/checkout/return", CSS, "/favicon.ico"]) {
      const r = await call(p, host);
      assert.equal(r.status, 404, `${host} ${p}`);
      assert.ok(!rewrite(r));
      assert.equal(r.headers.get("location"), null);
      assertSecure(r, p);
    }
  assert.equal(api.stats.byHost, before);
});

test("a `secure.` name the API does not know as a secure address is handled like any other public host", async () => {
  for (const [p, method] of [["/", "GET"], ["/about", "GET"], ["/_luran/checkout", "GET"], ["/_luran/checkout/return", "GET"], [CSS, "GET"], ["/_luran/data/products", "GET"]] as const) {
    const r = await call(p, "secure.nobody.example", method);
    const other = await call(p, "nobody.example", method);
    assert.equal(r.status, other.status, p);
    assert.ok(!rewrite(r), p);
    assert.equal(await r.text(), await other.text(), p);
  }
  assert.match(await (await call("/", "secure.nobody.example")).text(), /There is no site at this address/);
});

test("a customer's own domain that starts with `secure` is still a website", async () => {
  const host = "secure.com.ng";
  assert.ok(rewrite(await call("/", host)).endsWith(`/lsb/doc/${host}`));
  assert.ok(rewrite(await call("/about?x=1", host)).endsWith(`/lsb/doc/${host}/about?x=1`));
  assert.ok(rewrite(await call("/_luran/data/products", host)).endsWith(`/lsb/data/${host}/products`));
  assert.ok(rewrite(await call("/_luran/checkout/return", host)).endsWith(`/lsb/checkout-return/${host}`), "the public return page, not the secure one");
  assert.match((await call("/", host)).headers.get("content-security-policy")!, /script-src 'self'/, "the bundle headers, not the secure ones");
  for (const p of ["/favicon.ico", "/assets/glow-salon/hero.svg", "/_next/static/x.js"]) assert.equal((await call(p, host)).headers.get("x-middleware-next"), "1", p);
});

test("that website has its own secure address, which leads back to it", async () => {
  const host = "secure.secure.com.ng";
  assert.ok(rewrite(await call("/_luran/checkout", host)).endsWith(`/lsb/secure-checkout/${host}`));
  const home = await call("/", host);
  assert.equal(home.status, 303);
  assert.equal(home.headers.get("location"), "https://secure.com.ng/");
});

test("when the API cannot say whether a `secure.` name is a website, it answers 503", async () => {
  const set = (state: string) => fetch(`${process.env.LURAN_API_BASE!.replace("/api/v1", "")}/__mock/state`, { method: "POST", body: JSON.stringify({ slug: "moved-demo", state }) });
  await set("down");
  try {
    for (const p of ["/", "/about"]) {
      const r = await call(p, "secure.moved-demo.example");
      assert.equal(r.status, 503, p);
      assert.ok(!rewrite(r));
      assertSecure(r, p);
    }
  } finally {
    await set("published");
  }
});

test("an offline site sells nothing: checkout answers 503 in plain words, the return page and `/` still work", async () => {
  for (const slug of ["unpublished-demo", "suspended-abuse-demo", "suspended-paused-demo"]) {
    const host = `${slug}--secure.sites.test`;
    for (const method of ["GET", "POST"]) {
      const r = await call("/_luran/checkout?items=x:1", host, method);
      assert.equal(r.status, 503, `${slug} ${method}`);
      assert.ok(!rewrite(r));
      assertSecure(r, slug);
      assert.match(await r.text(), /This shop is not taking orders right now/);
    }
    assert.ok(rewrite(await call("/_luran/checkout/return?reference=lo-abcdef12", host)).includes("/lsb/secure-return/"), slug);
    assert.equal((await call("/", host)).status, 303, slug);
  }
});

test("when the API cannot say, the secure host answers 503 and nothing else", async () => {
  const r = await call("/_luran/checkout", "down-demo--secure.sites.test");
  assert.equal(r.status, 503);
  assert.ok(!rewrite(r));
  assertSecure(r);
});

test("order path only on secure hosts", async () => {
  const link = `/_luran/order?t=${"a".repeat(43)}`;
  for (const host of [SECURE, "secure.moved-demo.example", "unpublished-demo--secure.sites.test", "suspended-abuse-demo--secure.sites.test"])
    for (const method of ["GET", "HEAD"]) {
      const r = await call(link, host, method);
      assert.ok(rewrite(r).endsWith(`/lsb/secure-order/${host}?t=${"a".repeat(43)}`), `${method} ${host} ${rewrite(r)}`);
      assertSecure(r, host);
      assert.equal(r.headers.get("set-cookie"), null, "the route sets the cookie, not the proxy");
    }
  const post = await call(link, SECURE, "POST");
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  assert.ok(!rewrite(post));
  for (const host of [PUBLIC, "secure.com.ng", "secure.nobody.example", "sites.test", "secure.sites.test", "nobody--secure.sites.test"])
    for (const method of ["GET", "POST"]) {
      const r = await call(link, host, method);
      assert.ok(!rewrite(r).includes("secure-order"), `${method} ${host} ${rewrite(r)}`);
      assert.equal(r.headers.get("set-cookie"), null);
      assert.equal(r.headers.get("location"), null);
      if (host !== "sites.test") assert.equal(r.status, 404, `${method} ${host}`); // the renderer's own host has no such page either: Next answers it
    }
  for (const p of ["/_luran/order/", "/_luran/orderx", "/_luran/order/track"]) assert.equal((await call(p)).status, 404, p);
});

test("public hosts are as before: no secure rules, no secure routes", async () => {
  const get = await call("/_luran/checkout", PUBLIC);
  assert.equal(get.status, 405, "the old JSON checkout is POST only");
  assert.ok(rewrite(await call("/_luran/checkout", PUBLIC, "POST")).endsWith(`/lsb/checkout/${PUBLIC}`));
  assert.equal((await call(CSS, PUBLIC)).status, 404);
  assert.ok(rewrite(await call("/", PUBLIC)).endsWith(`/lsb/doc/${PUBLIC}`));
  assert.ok(rewrite(await call("/_luran/checkout/return", PUBLIC)).endsWith(`/lsb/checkout-return/${PUBLIC}`));
});

test("`secure.<sites domain>` and the apex `secure.com` are public hosts, not secure ones", async () => {
  for (const host of ["secure.sites.test", "secure.com"]) {
    const r = await call("/", host);
    assert.equal(r.status, 404, host);
    assert.match(await r.text(), /There is no site at this address/);
  }
});

test("the matcher sends static paths through the proxy on secure hosts only", () => {
  const matches = (url: string) => unstable_doesMiddlewareMatch({ config: config as never, url, headers: { host: new URL(url).host } });
  for (const p of ["/assets/glow-salon/hero.svg", "/fonts/a.css", "/favicon.ico", "/_next/static/x.js", "/_next/image"]) {
    assert.equal(matches(`https://${SECURE}${p}`), true, `secure ${p}`);
    assert.equal(matches(`https://secure.shop.example${p}`), true, `custom ${p}`);
    assert.equal(matches(`https://${PUBLIC}${p}`), false, `public ${p}`);
    assert.equal(matches(`https://sites.test${p}`), false, `renderer ${p}`);
  }
  for (const host of [SECURE, PUBLIC]) assert.equal(matches(`https://${host}/_luran/checkout`), true, host);
});

test("a public name the matcher mistakes for secure still gets its static files", async () => {
  const r = await call("/assets/glow-salon/hero.svg", "secure.sites.test");
  assert.equal(r.headers.get("x-middleware-next"), "1");
});

test("the stylesheet of a page is served from this host, under the secure headers", async () => {
  const { loadSecureShop } = await import("./secure/theme");
  const { secureCssFile } = await import("./secure/page");
  const shop = await loadSecureShop(SECURE);
  assert.ok(shop);
  assert.equal(shop.publicHost, PUBLIC);
  assert.equal(shop.state, "published");
  assert.ok(shop.bundle, "the checkout page needs the catalogue");
  assert.equal(shop.theme.color, "#1f4d3a");
  assert.equal(shop.theme.home, `https://${PUBLIC}/`);
  assert.ok(shop.theme.links.length > 0);

  const get = (host: string, file: string) => cssRoute(new Request("https://x/"), { params: Promise.resolve({ host, file }) });
  const ok = await get(SECURE, secureCssFile(shop.theme));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "text/css; charset=utf-8");
  assertSecure(ok);
  assert.ok((await ok.text()).includes("--brand:#1f4d3a"));

  assert.equal((await get(SECURE, "secure.000000000000.css")).status, 404);
  assert.equal((await get("nobody--secure.sites.test", secureCssFile(shop.theme))).status, 404);
  assert.equal((await get(PUBLIC, secureCssFile(shop.theme))).status, 404, "a public host has no secure stylesheet");
  assert.equal((await get("not a host", "x")).status, 404);
});

test("an offline shop is themed with the defaults and has no catalogue", async () => {
  const { loadSecureShop } = await import("./secure/theme");
  const shop = await loadSecureShop("unpublished-demo--secure.sites.test");
  assert.ok(shop);
  assert.equal(shop.state, "offline");
  assert.equal(shop.bundle, null);
  assert.equal(shop.theme.name, "Shop");
  assert.equal(await loadSecureShop("nobody--secure.sites.test"), null);
});

test("sign-in and account paths are served only on secure hosts, offline shops too", async () => {
  const pages: [string, string][] = [["/_luran/sign-in", "secure-sign-in"], ["/_luran/sign-in/confirm", "secure-confirm"], ["/_luran/account", "secure-account"]];
  for (const [p, route] of pages) {
    for (const host of [SECURE, "secure.moved-demo.example", "unpublished-demo--secure.sites.test", "suspended-abuse-demo--secure.sites.test"])
      for (const method of ["GET", "HEAD", "POST"]) {
        const r = await call(`${p}?t=${"a".repeat(43)}`, host, method);
        assert.ok(rewrite(r).endsWith(`/lsb/${route}/${host}?t=${"a".repeat(43)}`), `${method} ${host}${p} ${rewrite(r)}`);
        assertSecure(r, host);
        assert.equal(r.headers.get("set-cookie"), null, "the route sets cookies, not the proxy");
      }
    const put = await call(p, SECURE, "PUT");
    assert.equal(put.status, 405, p);
    assert.equal(put.headers.get("allow"), "GET, HEAD, POST");
    for (const host of [PUBLIC, "secure.com.ng", "secure.nobody.example", "nobody--secure.sites.test"]) {
      const r = await call(p, host);
      assert.ok(!rewrite(r).includes(route), `${host}${p} ${rewrite(r)}`);
      assert.equal(r.status, 404, `${host}${p}`);
    }
    for (const extra of [`${p}/`, `${p}x`, `/lsb/${route}/${SECURE}`]) assert.equal((await call(extra)).status, 404, extra);
  }
});
