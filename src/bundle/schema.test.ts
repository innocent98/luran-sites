// Run: npx tsx --test src/bundle/schema.test.ts   (node:test; also part of `npm test` in CI)
// Bundle v1 contract: the zod schema, the exported JSON Schema, and the shared corpus in fixtures/bundles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import Ajv from "ajv";
import { BundleSchema, BUNDLE_LIMITS, BUNDLE_ERROR_CODES, validateBundle, bundleByteSize } from "./schema";
import { buildBundleJsonSchema } from "./json-schema";

const ROOT = path.join(process.cwd(), "fixtures", "bundles");
const load = (dir: string) =>
  readdirSync(path.join(ROOT, dir))
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => ({ name: f.slice(0, -5), ...JSON.parse(readFileSync(path.join(ROOT, dir, f), "utf8")) }));

const exported = JSON.parse(readFileSync("schema/bundle-v1.schema.json", "utf8"));
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
const validateJsonSchema = ajv.compile(exported);

// Cross rules cannot be expressed in JSON Schema: the exported schema is allowed to accept these.
const CROSS = new Set(["duplicate_section_id", "duplicate_page_path", "duplicate_slot", "first_page_not_home", "html_forbidden_tag", "total_too_large", "html_too_large", "css_too_large", "js_too_large"]);
const key = (e: { code: string; path: string }) => `${e.code} @ ${e.path}`;

// A minimal valid bundle for the inline cases.
function mini(): Record<string, any> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return {
    version: 1,
    meta: { title: "Mini", description: "A tiny site." },
    layout: { header: { id: "site-header", html: "<nav>Mini</nav>" }, footer: null },
    pages: [{ path: "/", title: "Home", description: "Home page.", sections: [{ id: "hero", html: "<h1>Hello</h1>" }] }],
    css: "body{margin:0}",
    js: "",
    assets: [],
  };
}

test("corpus is non-trivial", () => {
  assert.equal(load("valid").length, 4);
  assert.ok(load("invalid").length >= 25);
});

test("every error code in the corpus is a documented code", () => {
  for (const c of load("invalid")) for (const e of c.expectedErrors) assert.ok((BUNDLE_ERROR_CODES as readonly string[]).includes(e.code), `undocumented code ${e.code} in ${c.name}`);
});

for (const c of load("valid")) {
  test(`valid corpus parses: ${c.name} (zod and exported JSON Schema)`, () => {
    const r = validateBundle(c.bundle);
    assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
    assert.ok(validateJsonSchema(c.bundle), JSON.stringify(validateJsonSchema.errors?.slice(0, 3)));
    assert.ok(bundleByteSize(r.ok ? r.bundle : mini()) <= BUNDLE_LIMITS.totalBytes);
  });
}

for (const c of load("invalid")) {
  test(`invalid corpus is rejected with its reason: ${c.name}`, () => {
    assert.ok(typeof c.reason === "string" && c.reason.length > 10, "every invalid file explains itself in `reason`");
    const r = validateBundle(c.bundle);
    assert.equal(r.ok, false, "must be rejected");
    if (r.ok) return;
    const got = new Set(r.errors.map(key));
    const want = new Set((c.expectedErrors as { code: string; path: string }[]).map(key));
    assert.deepEqual([...got].sort(), [...want].sort());
    // The exported JSON Schema must reject everything except the cross-rule cases.
    const crossOnly = (c.expectedErrors as { code: string }[]).every((e) => CROSS.has(e.code));
    if (!crossOnly) assert.equal(validateJsonSchema(c.bundle), false, "JSON Schema must reject a structural fault");
  });
}

test("duplicate id across layout and page is rejected", () => {
  const b = mini();
  b.pages[0].sections.push({ id: "site-header", html: "<p>dup</p>" });
  const r = validateBundle(b);
  assert.ok(!r.ok);
  assert.deepEqual(!r.ok && r.errors.map(key), ["duplicate_section_id @ pages.0.sections.1.id"]);
});

test("duplicate id on two pages is rejected", () => {
  const b = mini();
  b.pages.push({ path: "/about", title: "About", description: "", sections: [{ id: "hero", html: "<p>x</p>" }] });
  const r = validateBundle(b);
  assert.deepEqual(!r.ok && r.errors.map(key), ["duplicate_section_id @ pages.1.sections.0.id"]);
});

test("601KB bundle is rejected", () => {
  const b = mini();
  // 16 pages of nothing would trip the page cap, so fill 3 pages x 3 sections x 40KB... stay inside every per-field cap
  b.css = "a".repeat(BUNDLE_LIMITS.cssBytes);
  b.js = "b".repeat(BUNDLE_LIMITS.jsBytes);
  const filler = "<p>" + "x".repeat(BUNDLE_LIMITS.sectionHtmlBytes - 10) + "</p>";
  b.pages = [];
  for (let p = 0; p < 4; p++) b.pages.push({ path: p === 0 ? "/" : `/p${p}`, title: "T", description: "", sections: [0, 1, 2, 3].map((i) => ({ id: `s-${p}-${i}`, html: filler })) });
  assert.ok(bundleByteSize(b as never) > 601 * 1024);
  const r = validateBundle(b);
  assert.ok(!r.ok);
  assert.ok(!r.ok && r.errors.some((e) => e.code === "total_too_large" && e.path === ""), JSON.stringify(!r.ok && r.errors));
});

test("a bundle just under 600KB is accepted", () => {
  const b = mini();
  const filler = "<p>" + "x".repeat(BUNDLE_LIMITS.sectionHtmlBytes - 10) + "</p>";
  b.pages = [{ path: "/", title: "T", description: "", sections: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => ({ id: `s-${i}`, html: filler })) }];
  assert.ok(bundleByteSize(b as never) < BUNDLE_LIMITS.totalBytes);
  assert.ok(validateBundle(b).ok);
});

for (const p of ["/Admin", "/about/", "about", "/a/b/c", "//x", "/with space", "/_luran", "/a_b", "/" + "a".repeat(60), "/ünï"]) {
  test(`page path ${JSON.stringify(p.length > 20 ? p.slice(0, 12) + "..." : p)} is rejected`, () => {
    const b = mini();
    b.pages.push({ path: p, title: "X", description: "", sections: [{ id: "x-sec", html: "<p>x</p>" }] });
    const r = validateBundle(b);
    assert.ok(!r.ok, "must be rejected");
    assert.ok(!r.ok && r.errors.every((e) => e.path === "pages.1.path"));
  });
}

for (const p of ["/about", "/menu/lunch", "/a-b-1", "/" + "a".repeat(59)]) {
  test(`page path ${p.length > 20 ? "(59 chars)" : p} is accepted`, () => {
    const b = mini();
    b.pages.push({ path: p, title: "X", description: "", sections: [{ id: "x-sec", html: "<p>x</p>" }] });
    assert.ok(validateBundle(b).ok);
  });
}

test("a trailing newline does not slip past the path rule (Python $ trap)", () => {
  const b = mini();
  b.pages.push({ path: "/about\n", title: "X", description: "", sections: [{ id: "x-sec", html: "<p>x</p>" }] });
  assert.ok(!validateBundle(b).ok);
  assert.equal(validateJsonSchema(b), false);
});

test("section ids: pattern and length", () => {
  for (const id of ["A", "a", "1abc", "has_underscore", "has space", "x".repeat(42), "UPPER"]) {
    const b = mini();
    b.pages[0].sections[0].id = id;
    assert.ok(!validateBundle(b).ok, `id ${id} must be rejected`);
  }
  for (const id of ["ab", "hero-2", "x".repeat(41)]) {
    const b = mini();
    b.pages[0].sections[0].id = id;
    assert.ok(validateBundle(b).ok, `id ${id} must be accepted`);
  }
});

test("section html may not contain document or script containers", () => {
  for (const html of ["<script>alert(1)</script>", "<SCRIPT src=x></SCRIPT>", "<style>a{}</style>", "<html><body>x</body></html>", "<head></head>", "<body onload=x>"]) {
    const b = mini();
    b.pages[0].sections[0].html = html;
    const r = validateBundle(b);
    assert.ok(!r.ok && r.errors.some((e) => e.code === "html_forbidden_tag"), `${html} must be refused`);
  }
  const ok = mini();
  ok.pages[0].sections[0].html = "<p>script and style are fine as words; so are <b>tags</b> and a &lt;script&gt; entity</p>";
  assert.ok(validateBundle(ok).ok);
});

test("unknown keys are rejected at every level (strict objects)", () => {
  const b = mini();
  b.extra = 1;
  assert.ok(!validateBundle(b).ok);
  const c = mini();
  c.pages[0].sections[0].onclick = "x";
  assert.ok(!validateBundle(c).ok);
});

test("first page must be '/', paths unique, page and section counts capped", () => {
  const a = mini();
  a.pages[0].path = "/home";
  assert.deepEqual(validateBundle(a).ok === false && (validateBundle(a) as { errors: { code: string }[] }).errors.map((e) => e.code), ["first_page_not_home"]);
  const d = mini();
  d.pages.push({ ...structuredClone(d.pages[0]), sections: [{ id: "other", html: "<p>x</p>" }] });
  assert.ok((validateBundle(d) as { errors: { code: string }[] }).errors.some((e) => e.code === "duplicate_page_path"));
  const many = mini();
  many.pages = Array.from({ length: 13 }, (_, i) => ({ path: i === 0 ? "/" : `/p${i}`, title: "T", description: "", sections: [{ id: `sec-${i}`, html: "<p>x</p>" }] }));
  assert.ok((validateBundle(many) as { errors: { code: string }[] }).errors.some((e) => e.code === "too_many"));
  const empty = mini();
  empty.pages[0].sections = [];
  assert.ok((validateBundle(empty) as { errors: { code: string }[] }).errors.some((e) => e.code === "too_few"));
});

test("defaults: lang is 'en' when absent", () => {
  const r = validateBundle(mini());
  assert.ok(r.ok && r.bundle.meta.lang === "en");
});

test("length limits count Unicode code points (matches JSON Schema and Python len)", () => {
  const b = mini();
  b.meta.title = "😀".repeat(70); // 70 code points, 140 UTF-16 units
  assert.ok(validateBundle(b).ok);
  assert.ok(validateJsonSchema(b));
  b.meta.title = "😀".repeat(71);
  assert.ok(!validateBundle(b).ok);
  assert.equal(validateJsonSchema(b), false);
});

test("slots: unique, source union, ref required for upload", () => {
  const b = mini();
  b.assets = [{ slot: "hero", alt: "x", source: { kind: "none" } }, { slot: "hero", alt: "y", source: { kind: "none" } }];
  assert.ok((validateBundle(b) as { errors: { code: string }[] }).errors.some((e) => e.code === "duplicate_slot"));
  const c = mini();
  c.assets = [{ slot: "hero", alt: "x", source: { kind: "upload" } }];
  assert.ok(!validateBundle(c).ok);
  const d = mini();
  d.assets = [{ slot: "hero", alt: "x", source: { kind: "none", ref: "z" } }];
  assert.ok(!validateBundle(d).ok);
  const e = mini();
  e.assets = Array.from({ length: 41 }, (_, i) => ({ slot: `slot-${i}`, alt: "x", source: { kind: "none" } }));
  assert.ok(!validateBundle(e).ok);
});

test("BundleSchema alone (without the error mapper) also refuses a cross-rule fault", () => {
  const b = mini();
  b.pages[0].sections.push({ id: "site-header", html: "<p>dup</p>" });
  assert.equal(BundleSchema.safeParse(b).success, false);
});

test("the committed JSON Schema is what the generator produces now", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(buildBundleJsonSchema())), exported);
});
