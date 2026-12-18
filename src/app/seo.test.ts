import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { SiteSpec } from "../spec";
import { EMPTY_BOUND } from "../blocks/lib/bound";
import { absoluteImage, jsonLdFor, ogLocale, originFor, safeJson } from "./seo";
import type { Published } from "./tenant";

const spec = SiteSpec.parse(JSON.parse(fs.readFileSync("sites/mama-nkechi-kitchen.json", "utf8")));
const site = (over: Partial<Published> = {}): Published => ({ kind: "published", siteId: "s", versionId: "v", etag: "e", host: "mama.example.test", primaryHost: "mama.example.test", publishedAt: null, spec, bound: EMPTY_BOUND, plan: { poweredByRequired: false }, ...over });

test("safeJson never emits a raw < (no </script or <!-- breakout) and stays valid JSON", () => {
  const nasty = { a: "</script><script>alert(1)</script><!-- x", b: "\u2028" };
  const s = safeJson(nasty);
  assert.ok(!s.includes("<"));
  assert.deepEqual(JSON.parse(s), nasty);
});

test("originFor uses the primary host; images must pass the guard and are made absolute", () => {
  assert.match(originFor(site()), /^https?:\/\/mama\.example\.test$/);
  assert.equal(absoluteImage(site(), "javascript:alert(1)"), null);
  assert.equal(absoluteImage(site(), "data:image/png;base64,AAAA"), null);
  assert.match(absoluteImage(site(), "/assets/x.svg")!, /^https?:\/\/mama\.example\.test\/assets\/x\.svg$/);
  assert.equal(absoluteImage(site(), "https://res.cloudinary.com/d/a.jpg"), "https://res.cloudinary.com/d/a.jpg");
});

test("ogLocale", () => {
  assert.equal(ogLocale("en-NG"), "en_NG");
  assert.equal(ogLocale("en"), "en");
});

test("JSON-LD: a LocalBusiness on every page; Product with live price and availability on the shop page", () => {
  const bound = { ...EMPTY_BOUND, offerings: [{ id: "off_jollof", name: "Jollof (live)", description: null, price: { amount: 4800, currency: "NGN" }, imageUrl: null, category: null, available: false, updatedAt: "2026-12-18T00:00:00Z" }] };
  const home = spec.pages.find((p) => p.sections.some((s) => s.type === "product_grid"))!;
  const out = jsonLdFor(site({ bound }), home.slug);
  const biz = out[0] as Record<string, unknown>;
  assert.equal(biz["@type"], "LocalBusiness");
  assert.equal(biz.name, spec.meta.name);
  const jollof = out.find((o) => (o as { name?: string }).name === "Jollof (live)") as { offers: { price: number; availability: string } } | undefined;
  assert.ok(jollof, "live product present");
  assert.equal(jollof!.offers.price, 4800);
  assert.equal(jollof!.offers.availability, "https://schema.org/OutOfStock");
  for (const o of out) assert.ok(!safeJson(o).includes("<"));
});

test("JSON-LD: opening hours come from structured hours only", () => {
  const hours = { timezone: "Africa/Lagos", weekly: [{ day: "mon" as const, opens: "09:00", closes: "18:00" }, { day: "sun" as const, opens: null, closes: null }], display: [] };
  const biz = jsonLdFor(site({ bound: { ...EMPTY_BOUND, hours } }), "")[0] as { openingHoursSpecification: { dayOfWeek: string }[] };
  assert.deepEqual(biz.openingHoursSpecification.map((h) => h.dayOfWeek), ["Monday"]);
  assert.equal((jsonLdFor(site(), "")[0] as Record<string, unknown>).openingHoursSpecification, undefined);
});
