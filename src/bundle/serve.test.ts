// Run: npx tsx --test src/bundle/serve.test.ts
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assetResponse, clearAssets, dataResponse, documentResponse, type PublishedBundle } from "./serve";
import { hashText } from "./assemble";
import { validateBundle } from "./schema";

const bundle = (n: string) => {
  const r = validateBundle(JSON.parse(readFileSync(`fixtures/bundles/valid/${n}.json`, "utf8")).bundle);
  if (!r.ok) throw new Error("corpus");
  return r.bundle;
};
const BOUND = JSON.parse(readFileSync("fixtures/bound/adebayo-fashion.json", "utf8"));
const site = (n = "store-fashion", over: Partial<PublishedBundle> = {}): PublishedBundle => ({
  kind: "published_bundle", siteId: "s", versionId: "v", etag: "e", host: "adire.sites.test", primaryHost: "adire.sites.test", publishedAt: null,
  bundle: bundle(n), partsHash: "0123456789ab", bound: BOUND, plan: { poweredByRequired: false }, ...over,
});
const H = "adire.sites.test";
const parts = { current: "ffffffffffff" };
beforeEach(() => clearAssets());

test("a known page is 200 html with the pinned CSP and a short shared cache", async () => {
  const r = documentResponse(site(), ["shop"], { preview: false, parts, host: H });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type")!, /^text\/html/);
  assert.match(r.headers.get("content-security-policy")!, /^default-src 'none'; script-src 'self';/);
  assert.match(r.headers.get("cache-control")!, /s-maxage=60/);
  assert.match(await r.text(), /parts\.0123456789ab\.js/, "the version's pinned runtime, not the current one");
});

test("an unpinned version runs the current runtime", async () => {
  const r = documentResponse(site("store-fashion", { partsHash: null }), [], { preview: false, parts, host: H });
  assert.match(await r.text(), /parts\.ffffffffffff\.js/);
});

test("unknown path returns 404 not the home page", async () => {
  for (const segs of [["nope"], ["shop", "extra", "deep"], ["Shop"], ["..", "x"]]) {
    const r = documentResponse(site(), segs, { preview: false, parts, host: H });
    assert.equal(r.status, 404, segs.join("/"));
    const html = await r.text();
    assert.ok(html.includes("Page not found") && !html.includes('id="hero"'));
    assert.match(r.headers.get("content-security-policy")!, /script-src 'self'/);
  }
});

test("a preview is never cached and carries the dashboard frame-ancestors", () => {
  const r = documentResponse(site(), [], { preview: true, parts, host: H });
  assert.match(r.headers.get("cache-control")!, /no-store/);
  assert.match(r.headers.get("content-security-policy")!, /frame-ancestors/);
  assert.equal(r.headers.get("x-frame-options"), null);
});

test("css and js are served by hash, immutable, with the right types", async () => {
  const s = site();
  const css = assetResponse(s, `site.${hashText(s.bundle.css)}.css`, H);
  assert.equal(css.status, 200);
  assert.equal(await css.text(), s.bundle.css);
  assert.match(css.headers.get("content-type")!, /^text\/css/);
  assert.match(css.headers.get("cache-control")!, /immutable/);
  assert.equal(css.headers.get("x-content-type-options"), "nosniff");
  const js = assetResponse(s, `site.${hashText(s.bundle.js)}.js`, H);
  assert.match(js.headers.get("content-type")!, /^text\/javascript/);
});

test("a wrong hash or a malformed name is a 404, not the current file", () => {
  const s = site();
  for (const f of ["site.000000000000.css", "site.xyz.css", "site.0123456789ab.css/../x", "../site.css", "site..css", "site.0123456789ab.html"]) assert.equal(assetResponse(s, f, H).status, 404, f);
});

test("the previous version's files stay available for pages already loaded", async () => {
  const old = site();
  documentResponse(old, [], { preview: false, parts, host: H }); // the page a visitor loaded
  const next = site("law-firm"); // then the owner published something else
  const r = assetResponse(next, `site.${hashText(old.bundle.css)}.css`, H);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), old.bundle.css);
});

test("remembered files never cross tenants", () => {
  const a = site();
  documentResponse(a, [], { preview: false, parts, host: H });
  assert.equal(assetResponse(site("law-firm"), `site.${hashText(a.bundle.css)}.css`, "other.sites.test").status, 404);
});

test("data: products honours category and limit, drops non-Cloudinary images, hides internal fields", async () => {
  const s = site();
  s.bound = structuredClone(s.bound);
  s.bound.offerings[0].imageUrl = "https://evil.test/x.png";
  s.bound.offerings[1].imageUrl = "https://res.cloudinary.com/demo/image/upload/a.jpg";
  const all = await dataResponse(s, "products", new URLSearchParams("limit=2")).json();
  assert.equal(all.items.length, 2);
  assert.equal(all.items[0].imageUrl, null);
  assert.equal(all.items[1].imageUrl, "https://res.cloudinary.com/demo/image/upload/a.jpg");
  assert.ok(!("updatedAt" in all.items[0]));
  const cat = await dataResponse(s, "products", new URLSearchParams(`category=${encodeURIComponent(s.bound.offerings[0].category!.toUpperCase())}`)).json();
  assert.ok(cat.items.length >= 1 && cat.items.every((i: { category: string }) => i.category.toLowerCase() === s.bound.offerings[0].category!.toLowerCase()));
  const clamped = await dataResponse(s, "products", new URLSearchParams("limit=99999")).json();
  assert.ok(clamped.items.length <= 48);
  const junk = await dataResponse(s, "products", new URLSearchParams("limit=abc")).json();
  assert.ok(junk.items.length <= 24);
});

test("data: contact exposes the WhatsApp number, address and geo only", async () => {
  const body = await dataResponse(site(), "contact", new URLSearchParams()).json();
  assert.deepEqual(Object.keys(body).sort(), ["address", "geo", "whatsapp"]);
});

test("data: reviews and hours; unknown kind is 404", async () => {
  const r = await dataResponse(site(), "reviews", new URLSearchParams("limit=1")).json();
  assert.ok(r.items.length <= 1);
  const h = await dataResponse(site(), "hours", new URLSearchParams()).json();
  assert.ok("hours" in h);
  assert.equal(dataResponse(site(), "orders", new URLSearchParams()).status, 404);
});

test("a draft's files are only readable through the preview path, and never with a public cache header", async () => {
  const s = site();
  documentResponse(s, [], { preview: true, parts, host: H });
  const file = `site.${hashText(s.bundle.css)}.css`;
  assert.equal(assetResponse(null, file, H).status, 404, "the public path must not serve a draft");
  assert.equal(assetResponse(site("law-firm"), file, H).status, 404, "nor next to a different published bundle");
  const p = assetResponse(null, file, H, true);
  assert.equal(p.status, 200);
  assert.match(p.headers.get("cache-control")!, /no-store/);
  assert.ok(!/public|immutable/.test(p.headers.get("cache-control")!));
  assert.equal(assetResponse(null, "site.000000000000.css", H, true).status, 404);
});

test("a published document's files stay public; the preview path serves them too, but privately", async () => {
  const s = site();
  documentResponse(s, [], { preview: false, parts, host: H });
  const file = `site.${hashText(s.bundle.css)}.css`;
  assert.match(assetResponse(null, file, H).headers.get("cache-control")!, /immutable/);
  assert.match(assetResponse(null, file, H, true).headers.get("cache-control")!, /no-store/);
});
