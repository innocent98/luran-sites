// Generates the Bundle v1 contract artefacts and CHECKS every case against the TS schema while generating
// (a case whose hand-written expectation disagrees with the schema aborts):
//   npx tsx scripts/gen-bundle-corpus.ts
//   - schema/bundle-v1.schema.json   JSON Schema (draft-07) export of src/bundle/schema.ts, vendored by the backend
//   - fixtures/bundles/valid/*.json   4 complete sites (store, portfolio, law firm, restaurant): `{description, bundle}`
//   - fixtures/bundles/invalid/*.json single-fault cases: `{description, reason, expectedErrors:[{code,path}], bundle}`
// Never edit the generated files by hand: CI regenerates them and fails on a diff.
//
// Corpus rules (docs/sop/bundle-corpus-fixes.md). The four sites are what a model copies, so they must pass the QA worker clean (no error,
// no warning except an unfilled image slot) and the backend JS scan (an ALLOWED SUBSET, parsed with tree-sitter):
//   - The renderer adds NO class. It emits <header id data-luran-section>, <section id data-luran-section> and <footer id data-luran-section>;
//     a site styles its header and footer through a wrapper div it writes INSIDE the html (<div class="foot"><div class="wrap">...). A selector
//     like `.site-foot{}` against the footer element never matches, which is how the footers once rendered at contrast 1.0 to 1.7:1.
//   - Sections get their padding from `main>[data-luran-section]`, never `[data-luran-section]` (that would also pad the header and footer).
//   - Custom elements from the parts runtime are inline and empty until the runtime has run: give each `display:block` and a reserved size
//     (min-height, or aspect-ratio for luran-map), or the content they fill in later pushes the footer down (CLS).
//   - JS drives state with classList, data-attributes and CSS only: no open/location/eval/Function/animate(), no innerHTML family, no
//     style.* or --custom writes, no setAttribute of type/style/name/on*/href/src/action, no computed member writes, no HTML comment tokens.
//   - Interactive targets are at least 44px high and wide, and text colours reach 4.5:1 on the background they sit on.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BUNDLE_LIMITS, bundleByteSize, validateBundle, type BundleInput } from "../src/bundle/schema";
import { buildBundleJsonSchema } from "../src/bundle/json-schema";
import { law } from "./bundle-sites/law";
import { portfolio } from "./bundle-sites/portfolio";
import { restaurant } from "./bundle-sites/restaurant";
import { store } from "./bundle-sites/store";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = Record<string, any>;
const clone = <T,>(x: T): T => structuredClone(x);
const ROOT = "fixtures/bundles";
const write = (rel: string, data: unknown) => {
  const f = path.join(ROOT, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(data, null, 1) + "\n");
};

// ---------------------------------------------------------------- valid corpus
const valid: { name: string; description: string; bundle: BundleInput }[] = [
  { name: "store-fashion", description: "Lagos fashion store: 3 pages, products grid with checkout, WhatsApp, chat, form, hours, filled and empty layout.", bundle: store },
  { name: "portfolio-developer", description: "Developer portfolio: dark theme, filterable work grid in js, form and chat parts, 4 image slots.", bundle: portfolio },
  { name: "law-firm", description: "Law firm: formal theme, form with select field, hours and map parts, no image slots.", bundle: law },
  { name: "restaurant", description: "Restaurant: products as a list menu, reviews, hours, map, booking form, one image slot.", bundle: restaurant },
];

// ---------------------------------------------------------------- invalid corpus
// A small, valid base. Every invalid case is ONE fault applied to a clone of it.
const BASE: J = {
  version: 1,
  meta: { title: "Base", description: "A base bundle for the invalid corpus.", lang: "en" },
  layout: { header: { id: "site-header", html: '<nav><a href="/">Home</a><a href="/about">About</a></nav>' }, footer: { id: "site-footer", html: "<p>Footer</p>" } },
  pages: [
    { path: "/", title: "Home", description: "Home page.", sections: [{ id: "hero", html: "<h1>Hello</h1>" }, { id: "intro", html: "<p>Welcome.</p>" }] },
    { path: "/about", title: "About", description: "About page.", sections: [{ id: "about-text", html: "<p>About us.</p>" }] },
  ],
  css: "body{margin:0}",
  js: "",
  assets: [{ slot: "hero-image", alt: "A hero image", source: { kind: "none" } }],
};
const valid0 = validateBundle(BASE);
if (!valid0.ok) throw new Error("BASE must be valid: " + JSON.stringify(valid0.errors));

type Err = { code: string; path: string };
const bad: { name: string; description: string; reason: string; errors: Err[]; mutate: (b: J) => void }[] = [];
const add = (name: string, description: string, reason: string, errors: Err[], mutate: (b: J) => void) => bad.push({ name, description, reason, errors, mutate });
const e = (code: string, p: string): Err => ({ code, path: p });
const page = (p: string, id: string) => ({ path: p, title: "T", description: "", sections: [{ id, html: "<p>x</p>" }] });

add("missing-version", "No version marker.", "version is required", [e("required", "version")], (b) => delete b.version);
add("wrong-version", "version 2.", "only version 1 exists", [e("invalid_value", "version")], (b) => (b.version = 2));
add("unknown-top-level-key", "An extra top-level property.", "objects are closed", [e("unknown_field", "fonts")], (b) => (b.fonts = ["Inter"]));
add("unknown-section-key", "A section carrying an onclick key.", "objects are closed, a section is only {id, html}", [e("unknown_field", "pages.0.sections.0.onclick")], (b) => (b.pages[0].sections[0].onclick = "x()"));
add("missing-css", "css omitted.", "css is required (empty string is fine)", [e("required", "css")], (b) => delete b.css);
add("css-not-a-string", "css is an object.", "css must be a string", [e("invalid_type", "css")], (b) => (b.css = { a: 1 }));
add("missing-layout", "layout omitted.", "layout is required", [e("required", "layout")], (b) => delete b.layout);
add("layout-header-omitted", "layout.header omitted instead of null.", "header and footer must be present, null means none", [e("required", "layout.header")], (b) => delete b.layout.header);
add("layout-extra-key", "layout carries a sidebar.", "layout is only {header, footer}", [e("unknown_field", "layout.sidebar")], (b) => (b.layout.sidebar = null));
add("title-too-long", "meta.title of 71 characters.", "title is at most 70 code points", [e("too_long", "meta.title")], (b) => (b.meta.title = "t".repeat(71)));
add("title-empty", "meta.title is empty.", "title needs at least one character", [e("too_short", "meta.title")], (b) => (b.meta.title = ""));
add("description-too-long", "meta.description of 201 characters.", "description is at most 200 code points", [e("too_long", "meta.description")], (b) => (b.meta.description = "d".repeat(201)));
add("lang-malformed", "lang is not a BCP 47 tag.", "lang must look like en or en-NG", [e("pattern", "meta.lang")], (b) => (b.meta.lang = "EN_us"));
add("theme-color-not-hex", "themeColor is a colour name.", "themeColor must be #rrggbb", [e("pattern", "meta.themeColor")], (b) => (b.meta.themeColor = "green"));
add("no-pages", "pages is empty.", "at least one page", [e("too_few", "pages")], (b) => (b.pages = []));
add("thirteen-pages", "13 pages.", "at most 12 pages", [e("too_many", "pages")], (b) => (b.pages = [b.pages[0], ...Array.from({ length: 12 }, (_, i) => page(`/p${i}`, `sec-p${i}`))]));
add("page-path-uppercase", 'Page path "/Admin".', "paths are lowercase [a-z0-9-]", [e("pattern", "pages.1.path")], (b) => (b.pages[1].path = "/Admin"));
add("page-path-trailing-slash", 'Page path "/about/".', "no trailing slash", [e("pattern", "pages.1.path")], (b) => (b.pages[1].path = "/about/"));
add("page-path-no-leading-slash", 'Page path "about".', "paths start with /", [e("pattern", "pages.1.path")], (b) => (b.pages[1].path = "about"));
add("page-path-three-segments", 'Page path "/a/b/c".', "at most two segments", [e("pattern", "pages.1.path")], (b) => (b.pages[1].path = "/a/b/c"));
add("page-path-underscore", 'Page path "/_luran" (would collide with the renderer).', "only [a-z0-9-] in a segment, so the reserved /_luran namespace cannot be claimed", [e("pattern", "pages.1.path")], (b) => (b.pages[1].path = "/_luran"));
add("page-path-trailing-newline", 'Page path "/about\\n" (the Python $ trap).', "an end-of-string newline must not slip past the pattern", [e("pattern", "pages.1.path")], (b) => (b.pages[1].path = "/about\n"));
add("page-path-too-long", "Page path of 61 characters.", "paths are at most 60 code points", [e("too_long", "pages.1.path")], (b) => (b.pages[1].path = "/" + "a".repeat(30) + "/" + "b".repeat(29)));
add("first-page-not-home", 'First page is "/home".', 'the first page must be "/"', [e("first_page_not_home", "pages.0.path")], (b) => (b.pages[0].path = "/home"));
add("duplicate-page-path", "Two pages with path /about.", "page paths are unique", [e("duplicate_page_path", "pages.2.path")], (b) => b.pages.push({ ...page("/about", "other-about") }));
add("page-without-sections", "A page with no sections.", "at least one section per page", [e("too_few", "pages.1.sections")], (b) => (b.pages[1].sections = []));
add("sixty-one-sections", "61 sections on one page.", "at most 60 sections per page", [e("too_many", "pages.1.sections")], (b) => (b.pages[1].sections = Array.from({ length: 61 }, (_, i) => ({ id: `part-${i}`, html: "<p>x</p>" }))));
add("section-id-uppercase", 'Section id "Hero".', "section ids are lowercase kebab-case", [e("pattern", "pages.0.sections.0.id")], (b) => (b.pages[0].sections[0].id = "Hero"));
add("section-id-one-char", 'Section id "a".', "section ids have 2 to 41 characters", [e("pattern", "pages.0.sections.0.id")], (b) => (b.pages[0].sections[0].id = "a"));
add("section-id-underscore", 'Section id "hero_one".', "section ids use hyphens, not underscores", [e("pattern", "pages.0.sections.0.id")], (b) => (b.pages[0].sections[0].id = "hero_one"));
add("section-id-duplicate-in-page", "Two sections with the same id on one page.", "ids are unique across the whole bundle", [e("duplicate_section_id", "pages.0.sections.1.id")], (b) => (b.pages[0].sections[1].id = "hero"));
add("section-id-duplicate-with-layout", "A page section reuses the header id.", "ids are unique across layout and pages", [e("duplicate_section_id", "pages.0.sections.1.id")], (b) => (b.pages[0].sections[1].id = "site-header"));
add("section-id-duplicate-across-pages", "Two pages share a section id.", "ids are unique across pages", [e("duplicate_section_id", "pages.1.sections.0.id")], (b) => (b.pages[1].sections[0].id = "hero"));
add("section-html-empty", "A section with empty html.", "html needs at least one character", [e("too_short", "pages.0.sections.0.html")], (b) => (b.pages[0].sections[0].html = ""));
add("section-html-too-large", "Section html of 40 KB + 1 byte.", "section html is at most 40 KB (UTF-8 bytes)", [e("html_too_large", "pages.0.sections.0.html")], (b) => (b.pages[0].sections[0].html = "<p>" + "x".repeat(BUNDLE_LIMITS.sectionHtmlBytes - 6) + "</p>" + "y"));
add("html-script-tag", "Section html with an inline <script>.", "section html never contains <script>", [e("html_forbidden_tag", "pages.0.sections.0.html")], (b) => (b.pages[0].sections[0].html = "<h1>Hi</h1><script>alert(1)</script>"));
add("html-script-tag-mixed-case", "Section html with <ScRiPt src>.", "tag detection is case-insensitive without a flag", [e("html_forbidden_tag", "pages.0.sections.0.html")], (b) => (b.pages[0].sections[0].html = '<ScRiPt src="https://evil.test/x.js"></ScRiPt>'));
add("html-style-tag", "Section html with a <style> element.", "css lives in the css field", [e("html_forbidden_tag", "pages.0.sections.0.html")], (b) => (b.pages[0].sections[0].html = "<style>h1{color:red}</style><h1>Hi</h1>"));
add("html-body-tag", "Section html with <body>.", "sections are inner markup, never a document", [e("html_forbidden_tag", "pages.0.sections.0.html")], (b) => (b.pages[0].sections[0].html = "<body onload=x()><h1>Hi</h1></body>"));
add("html-document-tag", "Section html that is a whole document.", "sections are inner markup, never a document", [e("html_forbidden_tag", "pages.0.sections.0.html")], (b) => (b.pages[0].sections[0].html = "<html><head></head><p>x</p></html>"));
add("css-too-large", "css of 150 KB + 1 byte.", "css is at most 150 KB", [e("css_too_large", "css")], (b) => (b.css = "a{}".repeat(BUNDLE_LIMITS.cssBytes / 3) + "b"));
add("js-too-large", "js of 100 KB + 1 byte.", "js is at most 100 KB", [e("js_too_large", "js")], (b) => (b.js = ";".repeat(BUNDLE_LIMITS.jsBytes + 1)));
add("total-too-large", "Bundle over 600 KB (about 640 KB) with every field inside its own limit.", "the compact JSON of the whole bundle is at most 600 KB", [e("total_too_large", "")], (b) => {
  const filler = "<p>" + "x".repeat(BUNDLE_LIMITS.sectionHtmlBytes - 10) + "</p>";
  b.css = "a".repeat(BUNDLE_LIMITS.cssBytes);
  b.js = "b".repeat(BUNDLE_LIMITS.jsBytes);
  b.pages[0].sections = Array.from({ length: 5 }, (_, i) => ({ id: `big-${i}`, html: filler }));
  b.pages[1].sections = Array.from({ length: 4 }, (_, i) => ({ id: `huge-${i}`, html: filler }));
});
add("assets-over-forty", "41 image slots.", "at most 40 slots", [e("too_many", "assets")], (b) => (b.assets = Array.from({ length: 41 }, (_, i) => ({ slot: `slot-${i}`, alt: "x", source: { kind: "none" } }))));
add("slot-duplicate", "Two slots with the same name.", "slot names are unique", [e("duplicate_slot", "assets.1.slot")], (b) => b.assets.push({ slot: "hero-image", alt: "again", source: { kind: "none" } }));
add("slot-name-bad", 'Slot name "Hero Image".', "slot names follow the section id pattern", [e("pattern", "assets.0.slot")], (b) => (b.assets[0].slot = "Hero Image"));
add("slot-alt-too-long", "Slot alt text of 161 characters.", "alt is at most 160 code points", [e("too_long", "assets.0.alt")], (b) => (b.assets[0].alt = "a".repeat(161)));
add("slot-source-unknown-kind", 'Slot source kind "stock".', "source.kind is none, upload, offering or generated", [e("invalid_value", "assets.0.source.kind")], (b) => (b.assets[0].source = { kind: "stock", ref: "x" }));
add("slot-upload-without-ref", "An upload slot with no ref.", "upload, offering and generated need a ref", [e("required", "assets.0.source.ref")], (b) => (b.assets[0].source = { kind: "upload" }));
add("slot-none-with-ref", 'A "none" slot carrying a ref.', "none takes no other keys", [e("unknown_field", "assets.0.source.ref")], (b) => (b.assets[0].source = { kind: "none", ref: "x" }));

rmSync(path.join(ROOT, "valid"), { recursive: true, force: true });
rmSync(path.join(ROOT, "invalid"), { recursive: true, force: true });
const problems: string[] = [];

for (const v of valid) {
  const r = validateBundle(v.bundle);
  if (!r.ok) {
    problems.push(`valid ${v.name}: ${JSON.stringify(r.errors)}`);
    continue;
  }
  write(`valid/${v.name}.json`, { description: v.description, bundle: v.bundle });
  console.log(`valid ${v.name}: ${bundleByteSize(r.bundle)} bytes, ${r.bundle.pages.length} pages`);
}

const key = (x: Err) => `${x.code}@${x.path}`;
for (const c of bad) {
  const b = clone(BASE);
  c.mutate(b);
  const r = validateBundle(b);
  if (r.ok) {
    problems.push(`invalid ${c.name}: expected rejection, schema accepted it`);
    continue;
  }
  const got = r.errors.map(key).sort().join(" | ");
  const want = c.errors.map(key).sort().join(" | ");
  if (got !== want) {
    problems.push(`invalid ${c.name}: expected [${want}], schema says [${got}]`);
    continue;
  }
  write(`invalid/${c.name}.json`, { description: c.description, reason: c.reason, expectedErrors: c.errors, bundle: b });
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

mkdirSync("schema", { recursive: true });
writeFileSync("schema/bundle-v1.schema.json", JSON.stringify(buildBundleJsonSchema(), null, 2) + "\n");
writeFileSync(
  path.join(ROOT, "README.md"),
  `# Bundle v1 corpus

The shared proof that two implementations of the bundle contract (TypeScript in \`src/bundle/schema.ts\`, Python in the
backend) agree. **Generated by \`npm run gen:bundles\` (\`scripts/gen-bundle-corpus.ts\`) and checked against the TS schema on every
run**; never edit these files by hand. CI fails if the committed files differ from what the generator writes.

Contract: \`schema/bundle-v1.schema.json\` (JSON Schema draft-07, structure plus a sound subset of the limits) and the cross rules
in its \`$comment\` and in \`src/bundle/schema.ts\` (\`crossRuleIssues\`). Patterns end with \`(?![\\s\\S])\`, never \`$\`. Text limits count code
points; html, css, js and the total count UTF-8 bytes (KB = 1024) of the compact JSON.

| Dir | File shape | You must |
|---|---|---|
| \`valid/*.json\` | \`{ description, bundle }\` | accept \`bundle\` with no errors (4 complete sites: store, portfolio, law firm, restaurant) |
| \`invalid/*.json\` | \`{ description, reason, expectedErrors: [{code, path}], bundle }\` | reject \`bundle\`; the SET of \`(code, path)\` you produce equals \`expectedErrors\` (every case is single-fault on purpose) |

\`path\` is dotted with numeric array indices (\`pages.0.sections.2.html\`; \`""\` is the root). Cross-rule errors (\`duplicate_*\`,
\`first_page_not_home\`, \`html_forbidden_tag\`, \`total_too_large\`) are reported only when the structure is valid. Messages are not
compared. Structural codes: see \`BUNDLE_ERROR_CODES\` in \`src/bundle/schema.ts\`; an implementation may report a structural fault
with a different code as long as it rejects the bundle and points at the same \`path\`.

Hostile content (inline handlers, external scripts, credential inputs, \`javascript:\` URLs) is NOT a schema concern: it is
refused by the backend scan and contained by the CSP. The invalid corpus here is only about the shape.
`,
);
console.log(`valid ${valid.length}, invalid ${bad.length}`);
