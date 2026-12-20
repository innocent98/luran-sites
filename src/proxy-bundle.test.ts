// Run: npx tsx --test src/proxy-bundle.test.ts
// The proxy's routing of bundle sites, against the mock Luran API (which serves fixtures/bundles/valid as `bundle`).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { NextRequest } from "next/server";
import { createMockApi } from "./api/mock-server";

const kp = generateKeyPairSync("ed25519");
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
function mint(sub: string, over: Record<string, unknown> = {}) {
  const h = enc({ alg: "EdDSA", typ: "luran-preview", kid: "k1" });
  const c = enc({ iss: "luran-api", aud: "luran-renderer-preview", sub, ver: "ver_1", iat: now() - 5, exp: now() + 600, jti: "j" + Math.random(), ...over });
  return `${h}.${c}.${sign(null, Buffer.from(`${h}.${c}`), kp.privateKey).toString("base64url")}`;
}

let proxy: (req: NextRequest) => Promise<Response>;
let api: ReturnType<typeof createMockApi>;
let base: string;
before(async () => {
  api = createMockApi({ port: 0, key: "k", domain: "sites.test", partsHash: "0123456789ab" });
  const port = await api.listen();
  base = `http://127.0.0.1:${port}`;
  Object.assign(process.env, {
    SITES_SOURCE: "api", LURAN_API_BASE: `${base}/api/v1`, RENDERER_KEY: "k", SITES_DOMAIN: "sites.test", NODE_ENV: "production",
    PREVIEW_FRAME_ANCESTORS: "https://app.example.test",
  });
  delete process.env.LURAN_WIDGET_CHAT_ORIGIN;
  process.env.PREVIEW_PUBLIC_KEYS = JSON.stringify({ k1: kp.publicKey.export({ type: "spki", format: "pem" }).toString() });
  ({ proxy } = await import("./proxy"));
});
after(() => api.server.close());

const STORE = "store-fashion.sites.test";
const call = (path: string, host = STORE, extra: Record<string, string> = {}, method = "GET") =>
  proxy(new NextRequest(`https://${host}${path}`, { method, headers: { host, ...extra } }));
const rewrite = (r: Response) => r.headers.get("x-middleware-rewrite") ?? "";
const PINNED_START = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com";

test("a published bundle site rewrites to /lsb/doc with the pinned CSP", async () => {
  for (const [path, want] of [["/", `/lsb/doc/${STORE}`], ["/shop", `/lsb/doc/${STORE}/shop`], ["/shop?x=1", `/lsb/doc/${STORE}/shop?x=1`]]) {
    const r = await call(path);
    assert.ok(rewrite(r).endsWith(want), `${path} -> ${rewrite(r)}`);
    assert.ok(r.headers.get("content-security-policy")!.startsWith(PINNED_START));
    assert.equal(r.headers.get("x-frame-options"), "DENY");
  }
});

test("a spec site still goes to the old ISR page with the old CSP", async () => {
  const r = await call("/", "glow-salon.sites.test");
  assert.ok(rewrite(r).endsWith("/t/glow-salon.sites.test"), rewrite(r));
  assert.match(r.headers.get("content-security-policy")!, /^default-src 'self'/);
});

test("internal prefixes are not reachable, including /lsb", async () => {
  for (const p of ["/lsb/doc/x", "/lsb", "/t/x", "/p/x", "/f/x"]) assert.equal((await call(p)).status, 404, p);
});

test("css, js, parts and data under /_luran/ rewrite to their internal handlers", async () => {
  const cases: [string, string][] = [
    ["/_luran/site.0123456789ab.css", `/lsb/asset/${STORE}/site.0123456789ab.css`],
    ["/_luran/site.0123456789ab.js", `/lsb/asset/${STORE}/site.0123456789ab.js`],
    ["/_luran/parts.0123456789ab.js", `/lsb/asset/${STORE}/parts.0123456789ab.js`],
    ["/_luran/data/products?limit=4&category=Shirts", `/lsb/data/${STORE}/products?limit=4&category=Shirts`],
    ["/_luran/data/reviews", `/lsb/data/${STORE}/reviews`],
    ["/_luran/data/hours", `/lsb/data/${STORE}/hours`],
    ["/_luran/data/contact", `/lsb/data/${STORE}/contact`],
  ];
  for (const [path, want] of cases) assert.ok(rewrite(await call(path)).endsWith(want), `${path} -> ${rewrite(await call(path))}`);
});

test("anything else under /_luran/ is a JSON 404; non-GET is 405", async () => {
  for (const p of ["/_luran/site.zz.css", "/_luran/site.0123456789ab.html", "/_luran/parts.ABCDEF012345.js", "/_luran/data/orders", "/_luran/data/products/x", "/_luran/", "/_luran/nope", "/_luran/site.0123456789ab.css/.."]) {
    const r = await call(p);
    assert.equal(r.status, 404, p);
    assert.match(r.headers.get("content-type")!, /json/);
  }
  assert.equal((await call("/_luran/data/products", STORE, {}, "POST")).status, 405);
});

test("a spec site, an unpublished site and an unknown host serve nothing under /_luran/ (without a preview cookie)", async () => {
  assert.equal((await call("/_luran/site.0123456789ab.css", "glow-salon.sites.test")).status, 404);
  assert.equal((await call("/_luran/data/products", "unpublished-demo.sites.test")).status, 404);
  assert.equal((await call("/_luran/data/products", "nobody.sites.test")).status, 404);
  assert.equal((await call("/_luran/data/products", "suspended-abuse-demo.sites.test")).status, 404);
});

test("forms keep their own handling under /_luran/forms", async () => {
  const r = await call("/_luran/forms/contact", STORE, {}, "POST");
  assert.ok(rewrite(r).endsWith(`/f/${STORE}/contact`), rewrite(r));
});

// ---------------------------------------------------------------- previews
async function previewCookie(host: string, site: string) {
  const pt = mint(site);
  const r = await call(`/?preview=1&pt=${pt}`, host, { "sec-fetch-dest": "iframe" });
  const set = r.headers.get("set-cookie") ?? "";
  const m = /luran_pv=([^;]+)/.exec(set);
  assert.ok(m, `no cookie: ${r.status} ${set}`);
  return `luran_pv=${m[1]}`;
}

test("a signed preview of a bundle version goes to /lsb/preview with the dashboard as frame-ancestor", async () => {
  const cookie = await previewCookie(STORE, "site_store-fashion");
  const r = await call("/shop?preview=1", STORE, { cookie, "sec-fetch-dest": "iframe" });
  assert.ok(rewrite(r).includes(`/lsb/preview/${STORE}/shop`), rewrite(r));
  const csp = r.headers.get("content-security-policy")!;
  assert.ok(csp.startsWith(PINNED_START) && csp.includes("frame-ancestors https://app.example.test"), csp);
  assert.match(r.headers.get("cache-control")!, /no-store/);
  assert.equal(r.headers.get("x-middleware-request-x-luran-preview-ver"), "ver_1");
});

test("a signed preview of a spec site still goes to /p", async () => {
  const cookie = await previewCookie("glow-salon.sites.test", "site_glow-salon");
  const r = await call("/?preview=1", "glow-salon.sites.test", { cookie, "sec-fetch-dest": "iframe" });
  assert.ok(rewrite(r).includes("/p/glow-salon.sites.test"), rewrite(r));
});

test("preview sub-resources: a valid cookie reaches the assets and the preview data route of an unpublished site", async () => {
  await fetch(`${base}/__mock/state`, { method: "POST", body: JSON.stringify({ slug: "law-firm", state: "unpublished" }) });
  const host = "law-firm.sites.test";
  const cookie = await previewCookie(host, "site_law-firm");
  const d = await call("/_luran/data/hours", host, { cookie });
  assert.ok(rewrite(d).endsWith(`/lsb/pdata/${host}/hours`), rewrite(d));
  assert.equal(d.headers.get("x-middleware-request-x-luran-preview-ver"), "ver_1");
  const a = await call("/_luran/site.0123456789ab.css", host, { cookie });
  assert.ok(rewrite(a).endsWith(`/lsb/passet/${host}/site.0123456789ab.css`), rewrite(a));
  assert.equal(a.headers.get("x-middleware-request-x-luran-preview-ver"), "ver_1");
  const shared = await call("/_luran/parts.0123456789ab.js", host, { cookie });
  assert.ok(rewrite(shared).endsWith(`/lsb/asset/${host}/parts.0123456789ab.js`), "the runtime is the same static file for everyone");
  const bridge = await call("/_luran/preview-bridge.js", host, { cookie });
  assert.ok(rewrite(bridge).endsWith(`/lsb/passet/${host}/preview-bridge.js`), "the dashboard bridge is only reachable with a preview cookie");
  assert.equal((await call("/_luran/preview-bridge.js", host)).status, 404, "no cookie on an unpublished site: no bridge");
  assert.equal((await call("/_luran/data/hours", host)).status, 404, "no cookie, no data");
  const forged = await call("/_luran/data/hours", host, { cookie: "luran_pv=abc.def.ghi" });
  assert.equal(forged.status, 404);
  const other = await call("/_luran/data/hours", host, { cookie: `luran_pv=${mint("site_someone-else").split("=")[0]}` });
  assert.equal(other.status, 404);
});

test("a client-supplied preview-version header never reaches a live bundle request", async () => {
  const r = await call("/", STORE, { "x-luran-preview-ver": "evil" });
  assert.equal(r.headers.get("x-middleware-request-x-luran-preview-ver"), null);
});

test("a published bundle site hands the bridge file to the public asset route, which does not have it", async () => {
  const r = await call("/_luran/preview-bridge.js", STORE, { "x-luran-preview-ver": "evil" });
  assert.ok(rewrite(r).includes(`/lsb/asset/${STORE}/preview-bridge.js`), rewrite(r));
  assert.equal(r.headers.get("x-middleware-request-x-luran-preview-ver"), null);
});

test("chat widget paths: live bundle sites only, GET only, never in a preview or on a spec site", async () => {
  const live = await call("/_luran/widget-api/widget/public/config/tenant_0123456789", STORE);
  assert.ok(rewrite(live).endsWith(`/lsb/wapi/${STORE}/tenant_0123456789`), rewrite(live));
  for (const f of ["widget.js", "widget-init.js"]) assert.ok(rewrite(await call(`/_luran/${f}`, STORE)).endsWith(`/lsb/asset/${STORE}/${f}`), f);
  const post = await call("/_luran/widget-api/widget/public/config/tenant_0123456789", STORE, {}, "POST");
  assert.equal(post.status, 405);
  assert.equal((await call("/_luran/widget-api/widget/public/config/x", STORE)).status, 404, "an id that is not a tenant id");
  assert.equal((await call("/_luran/widget-api/other", STORE)).status, 404);
  assert.equal((await call("/_luran/widget-api/widget/public/config/tenant_0123456789", "glow-salon.sites.test")).status, 404, "a spec site has no widget api");
  assert.equal((await call("/_luran/widget.js", "glow-salon.sites.test")).status, 404);
  const host = "law-firm.sites.test";
  const cookie = await previewCookie(host, "site_law-firm");
  assert.equal((await call("/_luran/widget-init.js", host, { cookie })).status, 404, "a preview carries no chat widget");
  assert.equal((await call("/_luran/widget-api/widget/public/config/tenant_0123456789", host, { cookie })).status, 404);
});

// ---------------------------------------------------------------- review fixes
test("owner previews a PUBLISHED bundle site: the bridge, the draft's own files and its data come from the preview routes", async () => {
  const cookie = await previewCookie(STORE, "site_store-fashion");
  const bridge = await call("/_luran/preview-bridge.js", STORE, { cookie });
  assert.ok(rewrite(bridge).endsWith(`/lsb/passet/${STORE}/preview-bridge.js`), rewrite(bridge));
  assert.equal(bridge.headers.get("x-middleware-request-x-luran-preview-ver"), "ver_1");
  const css = await call("/_luran/site.0123456789ab.css", STORE, { cookie });
  assert.ok(rewrite(css).endsWith(`/lsb/passet/${STORE}/site.0123456789ab.css`), rewrite(css));
  assert.equal(css.headers.get("x-middleware-request-x-luran-preview-ver"), "ver_1");
  const data = await call("/_luran/data/products", STORE, { cookie });
  assert.ok(rewrite(data).endsWith(`/lsb/pdata/${STORE}/products`), rewrite(data));
  // shared, version-independent files stay on the public routes
  assert.ok(rewrite(await call("/_luran/parts.0123456789ab.js", STORE, { cookie })).endsWith(`/lsb/asset/${STORE}/parts.0123456789ab.js`));
  assert.ok(rewrite(await call("/_luran/widget.js", STORE, { cookie })).endsWith(`/lsb/asset/${STORE}/widget.js`));
  // no cookie, or a cookie for another site: the public routes, with no preview version header
  for (const c of [undefined, (await previewCookie("law-firm.sites.test", "site_law-firm"))]) {
    const r = await call("/_luran/site.0123456789ab.css", STORE, c ? { cookie: c } : {});
    assert.ok(rewrite(r).endsWith(`/lsb/asset/${STORE}/site.0123456789ab.css`), rewrite(r));
    assert.equal(r.headers.get("x-middleware-request-x-luran-preview-ver"), null);
  }
});

const LOCKED = "default-src 'none'; frame-ancestors 'none'";
test("every /_luran response and every redirect from the proxy carries a locked-down CSP", async () => {
  const cookie = await previewCookie(STORE, "site_store-fashion");
  const answers: [string, Response][] = [
    ["unknown path", await call("/_luran/nope", STORE)],
    ["method", await call("/_luran/data/hours", STORE, {}, "POST")],
    ["site css", await call("/_luran/site.0123456789ab.css", STORE)],
    ["parts", await call("/_luran/parts.0123456789ab.js", STORE)],
    ["data", await call("/_luran/data/hours", STORE)],
    ["widget api", await call("/_luran/widget-api/widget/public/config/tenant_0123456789", STORE)],
    ["preview passet", await call("/_luran/preview-bridge.js", STORE, { cookie })],
    ["preview pdata", await call("/_luran/data/hours", STORE, { cookie })],
    ["token redirect", await call(`/?preview=1&pt=${mint("site_store-fashion")}`, STORE, { "sec-fetch-dest": "iframe" })],
  ];
  for (const [name, r] of answers) {
    // the one redirect that frames the preview keeps its dashboard as the only frame-ancestor, still with default-src 'none'
    const want = name === "token redirect" ? "default-src 'none'; frame-ancestors https://app.example.test" : LOCKED;
    assert.equal(r.headers.get("content-security-policy"), want, `${name} (${r.status})`);
  }
  const bad = await call(`/?preview=1&pt=garbage`, STORE, { "sec-fetch-dest": "iframe" });
  assert.equal(bad.headers.get("content-security-policy"), LOCKED, "an invalid token is cleaned up with the locked policy");
});
