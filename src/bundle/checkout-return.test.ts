// Run: npx tsx --test src/bundle/checkout-return.test.ts
// The page Paystack sends the buyer back to: the site's theme, the CURRENT runtime, and headers that keep the reference private.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assetResponse, checkoutReturnResponse, type PublishedBundle } from "./serve";
import { validateBundle } from "./schema";
import { tenantCsp } from "@/api/security-headers";

const BOUND = JSON.parse(readFileSync("fixtures/bound/store-fashion.json", "utf8"));
const OLD = "aaaaaaaaaaaa";
const NEW = "bbbbbbbbbbbb";
function site(partsHash: string | null): PublishedBundle {
  const r = validateBundle(JSON.parse(readFileSync("fixtures/bundles/valid/store-fashion.json", "utf8")).bundle);
  if (!r.ok) throw new Error("corpus");
  return { kind: "published_bundle", siteId: "s", versionId: "v", etag: "e", host: "ret.sites.test", primaryHost: "ret.sites.test", publishedAt: null, bundle: r.bundle, partsHash, widget: { tenantId: "t", publicKey: ["pk", "live", "abcdefgh12345678"].join("_") }, bound: BOUND, plan: { poweredByRequired: false } };
}

test("the return page loads the CURRENT runtime even when the version is pinned to an older one", async () => {
  const r = checkoutReturnResponse(site(OLD), { parts: { current: NEW }, host: "ret.sites.test" });
  const html = await r.text();
  assert.match(html, new RegExp(`/_luran/parts\\.${NEW}\\.js`));
  assert.ok(!html.includes(`parts.${OLD}.js`), "an older runtime has no return element");
  assert.match(html, /<luran-checkout-return>/);
});

test("headers: no Referer, never cached, never indexed, the pinned CSP and no framing", () => {
  const r = checkoutReturnResponse(site(null), { parts: { current: NEW }, host: "ret.sites.test" });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  assert.match(r.headers.get("x-robots-tag") ?? "", /noindex/);
  assert.equal(r.headers.get("content-security-policy"), tenantCsp());
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.match(r.headers.get("content-type") ?? "", /^text\/html/);
});

test("the document: noindex, no canonical, no inline script, no chat widget, the site's own css, and no order data in it", async () => {
  const html = await checkoutReturnResponse(site(OLD), { parts: { current: NEW }, host: "ret.sites.test" }).text();
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.ok(!/rel="canonical"/.test(html));
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), "no inline script");
  assert.ok(!/widget/.test(html), "no chat widget on the return page");
  assert.match(html, /<link rel="stylesheet" href="\/_luran\/site\.[0-9a-f]{12}\.css">/);
  assert.match(html, /<title>Your order \| /);
  assert.match(html, /<noscript>/);
  assert.ok(!/lo-[0-9a-f]{8}/.test(html), "the reference is in the URL only; the server never puts one in the page");
});

test("with no runtime shipped the page still renders (static text), and the site's css is served for it", async () => {
  const s = site(null);
  const html = await checkoutReturnResponse(s, { parts: { current: null }, host: "ret.sites.test" }).text();
  assert.ok(!/parts\.[0-9a-f]{12}\.js/.test(html));
  const css = /\/_luran\/(site\.[0-9a-f]{12}\.css)/.exec(html)![1];
  assert.equal(assetResponse(s, css, "ret.sites.test").status, 200);
});
