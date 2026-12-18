// Run: npx tsx --test src/edit/*.test.ts   (node:test, no extra dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEditOps, type ApplyResult } from "./apply";
import { SiteSpec } from "../spec";
import { canRedo, canUndo, commit, createHistory, HISTORY_CAP, redo, undo } from "./history";

const img = (n: number) => ({ src: `https://example.com/${n}.jpg`, alt: `img ${n}` });

function makeSpec(): SiteSpec {
  return SiteSpec.parse({
    schema_version: 1,
    slug: "test-shop",
    meta: { name: "Test Shop", tagline: "Things", locale: "en", currency: "NGN" },
    theme: {
      style: "atelier",
      fonts: "editorial-serif",
      palette: { primary: "#1f3a2e", accent: "#c8963e", background: "#fbf8f3", surface: "#f1ebe0", text: "#1c1c1c", muted: "#6b6b66" },
      radius: "sm",
      density: "spacious",
      buttons: "solid",
      motion: "subtle",
    },
    nav: [
      { label: "Home", pageSlug: "" },
      { label: "Menu", pageSlug: "menu" },
    ],
    headerCta: { label: "Chat", action: { kind: "chat" } },
    contact: { whatsapp: "2348000000000", hours: [], social: [] },
    chat: { enabled: true },
    pages: [
      {
        id: "home",
        slug: "",
        title: "Home",
        sections: [
          { id: "hero", type: "hero", variant: "split", heading: "Hello", subheading: "Sub", primaryCta: { label: "Go", action: { kind: "anchor", sectionId: "contact" } }, badges: [] },
          { id: "grid", type: "product_grid", variant: "cards", heading: "Shop", columns: 3, itemAction: "whatsapp", items: [{ id: "p1", name: "Thing" }] },
          { id: "gallery", type: "gallery", variant: "grid", images: [img(1), img(2), img(3)] },
          { id: "reviews", type: "testimonials", variant: "cards", heading: "Loved", items: [{ quote: "Great", author: "Ada" }] },
          { id: "contact", type: "contact", variant: "split", heading: "Find us" },
        ],
      },
      {
        id: "menu",
        slug: "menu",
        title: "Menu",
        sections: [{ id: "menu-hero", type: "hero", variant: "centered", heading: "Menu", badges: [] }],
      },
    ],
  });
}

const ok = (r: ApplyResult) => {
  assert.equal(r.ok, true, r.ok ? "" : JSON.stringify(r.errors));
  return (r as Extract<ApplyResult, { ok: true }>).spec;
};
const bad = (r: ApplyResult) => {
  assert.equal(r.ok, false, "expected failure");
  return (r as Extract<ApplyResult, { ok: false }>).errors;
};
const ids = (s: SiteSpec, page = 0) => s.pages[page].sections.map((x) => x.id);
const FAQ = { id: "faq", type: "faq", variant: "accordion", heading: "FAQ", items: [{ q: "Q1", a: "A1" }, { q: "Q2", a: "A2" }] } as const;

// ---------- each op type ----------

test("update_section merges shallowly and keeps untouched fields", () => {
  const s = makeSpec();
  const out = ok(applyEditOps(s, [{ op: "update_section", sectionId: "hero", props: { heading: "Warmer", tone: "inverted" } }]));
  const hero = out.pages[0].sections[0];
  assert.equal(hero.type, "hero");
  assert.equal(hero.heading, "Warmer");
  assert.equal(hero.tone, "inverted");
  assert.equal((hero as { subheading?: string }).subheading, "Sub");
});

test("update_section: null clears an optional field", () => {
  const out = ok(applyEditOps(makeSpec(), [{ op: "update_section", sectionId: "hero", props: { subheading: null } }]));
  assert.equal("subheading" in out.pages[0].sections[0], false);
});

test("add_section after a section, at the start, and rejects bad anchors", () => {
  const s = makeSpec();
  assert.deepEqual(ids(ok(applyEditOps(s, [{ op: "add_section", pageId: "home", afterSectionId: "grid", section: FAQ }]))), ["hero", "grid", "faq", "gallery", "reviews", "contact"]);
  assert.equal(ids(ok(applyEditOps(s, [{ op: "add_section", pageId: "home", afterSectionId: null, section: FAQ }])))[0], "faq");
  bad(applyEditOps(s, [{ op: "add_section", pageId: "home", afterSectionId: "menu-hero", section: FAQ }])); // on another page
  bad(applyEditOps(s, [{ op: "add_section", pageId: "nope", afterSectionId: null, section: FAQ }]));
  bad(applyEditOps(s, [{ op: "add_section", pageId: "home", afterSectionId: "grid", section: { ...FAQ, id: "hero" } }])); // duplicate id
});

test("remove_section removes it, refuses the last section, and refuses to orphan an anchor", () => {
  const s = makeSpec();
  assert.deepEqual(ids(ok(applyEditOps(s, [{ op: "remove_section", sectionId: "reviews" }]))), ["hero", "grid", "gallery", "contact"]);
  assert.match(bad(applyEditOps(s, [{ op: "remove_section", sectionId: "menu-hero" }]))[0].message, /at least one section/);
  // hero CTA anchors to "contact": removing contact would dangle
  assert.match(bad(applyEditOps(s, [{ op: "remove_section", sectionId: "contact" }]))[0].message, /missing section/);
  // ...unless the same batch also re-points the anchor
  ok(applyEditOps(s, [
    { op: "update_section", sectionId: "hero", props: { primaryCta: { label: "Go", action: { kind: "chat" } } } },
    { op: "remove_section", sectionId: "contact" },
  ]));
});

test("move_section: after another, to the start, across pages; rejects self/unknown", () => {
  const s = makeSpec();
  assert.deepEqual(ids(ok(applyEditOps(s, [{ op: "move_section", sectionId: "contact", afterSectionId: "grid" }]))), ["hero", "grid", "contact", "gallery", "reviews"]);
  assert.deepEqual(ids(ok(applyEditOps(s, [{ op: "move_section", sectionId: "contact", afterSectionId: null }]))), ["contact", "hero", "grid", "gallery", "reviews"]);
  assert.deepEqual(ids(ok(applyEditOps(s, [{ op: "move_section", sectionId: "hero", afterSectionId: "contact" }]))), ["grid", "gallery", "reviews", "contact", "hero"]);
  assert.deepEqual(ids(ok(applyEditOps(s, [{ op: "move_section", sectionId: "reviews", afterSectionId: "menu-hero" }])), 1), ["menu-hero", "reviews"]);
  bad(applyEditOps(s, [{ op: "move_section", sectionId: "hero", afterSectionId: "hero" }]));
  bad(applyEditOps(s, [{ op: "move_section", sectionId: "ghost", afterSectionId: null }]));
});

test("set_theme merges, deep-merges palette, rejects unknown keys and bad values", () => {
  const s = makeSpec();
  const out = ok(applyEditOps(s, [{ op: "set_theme", theme: { fonts: "classic-serif", density: "compact" } }]));
  assert.equal(out.theme.fonts, "classic-serif");
  assert.equal(out.theme.density, "compact");
  assert.equal(out.theme.palette.primary, "#1f3a2e");
  assert.match(bad(applyEditOps(s, [{ op: "set_theme", theme: { fontFamily: "Comic Sans" } }]))[0].message, /unknown field/);
  bad(applyEditOps(s, [{ op: "set_theme", theme: { fonts: "comic-sans" } }]));
});

test("set_theme_palette merges only the given colours; rejects non-hex and unknown names", () => {
  const s = makeSpec();
  const out = ok(applyEditOps(s, [{ op: "set_theme_palette", palette: { primary: "#0b2a6f" } }]));
  assert.equal(out.theme.palette.primary, "#0b2a6f");
  assert.equal(out.theme.palette.accent, "#c8963e");
  bad(applyEditOps(s, [{ op: "set_theme_palette", palette: { primary: "navy" } }]));
  assert.match(bad(applyEditOps(s, [{ op: "set_theme_palette", palette: { brand: "#000000" } }]))[0].message, /unknown field/);
});

test("update_meta merges and rejects unknown keys", () => {
  const s = makeSpec();
  assert.equal(ok(applyEditOps(s, [{ op: "update_meta", meta: { tagline: "New" } }])).meta.tagline, "New");
  assert.equal(ok(applyEditOps(s, [{ op: "update_meta", meta: { locale: "fr" } }])).meta.locale, "fr");
  bad(applyEditOps(s, [{ op: "update_meta", meta: { locale: "French" } }]));
  bad(applyEditOps(s, [{ op: "update_meta", meta: { foo: 1 } }]));
});

test("set_header_cta sets and clears", () => {
  const s = makeSpec();
  assert.equal(ok(applyEditOps(s, [{ op: "set_header_cta", cta: null }])).headerCta, undefined);
  assert.equal(ok(applyEditOps(s, [{ op: "set_header_cta", cta: { label: "Call", action: { kind: "call" } } }])).headerCta?.label, "Call");
});

test("update_site: add a social link, nav; rejects javascript: URLs and unknown keys", () => {
  const s = makeSpec();
  const out = ok(applyEditOps(s, [{ op: "update_site", contact: { social: [{ network: "instagram", url: "https://instagram.com/example" }] } }]));
  assert.equal(out.contact.social[0].url, "https://instagram.com/example");
  assert.equal(out.contact.whatsapp, "2348000000000");
  bad(applyEditOps(s, [{ op: "update_site", contact: { social: [{ network: "instagram", url: "javascript:alert(1)" }] } }]));
  bad(applyEditOps(s, [{ op: "update_site", contact: { fax: "1" } }]));
  bad(applyEditOps(s, [{ op: "update_site", nav: [{ label: "Ghost", pageSlug: "ghost" }] }])); // nav consistency
  assert.equal(ok(applyEditOps(s, [{ op: "update_site", chat: { greeting: "Hi!" } }])).chat.greeting, "Hi!");
});

test("add_page / remove_page keep nav consistent; home page is protected", () => {
  const s = makeSpec();
  const page = { id: "about", slug: "about", title: "About", sections: [{ id: "about-hero", type: "hero", variant: "centered", heading: "About", badges: [] }] };
  const added = ok(applyEditOps(s, [{ op: "add_page", page }, { op: "update_site", nav: [...s.nav, { label: "About", pageSlug: "about" }] }]));
  assert.equal(added.pages.length, 3);
  const removed = ok(applyEditOps(s, [{ op: "remove_page", pageId: "menu" }]));
  assert.equal(removed.pages.length, 1);
  assert.deepEqual(removed.nav.map((n) => n.pageSlug), [""]); // nav entry pruned automatically
  assert.match(bad(applyEditOps(s, [{ op: "remove_page", pageId: "home" }]))[0].message, /home page/);
  bad(applyEditOps(s, [{ op: "add_page", page: { ...page, slug: "menu" } }])); // duplicate slug
});

// ---------- safety / invariants ----------

test("update_section can never change id or type", () => {
  const s = makeSpec();
  assert.match(bad(applyEditOps(s, [{ op: "update_section", sectionId: "hero", props: { id: "other" } }]))[0].message, /never be changed/);
  assert.match(bad(applyEditOps(s, [{ op: "update_section", sectionId: "hero", props: { type: "faq" } }]))[0].message, /never be changed/);
  // a no-op restatement is tolerated
  ok(applyEditOps(s, [{ op: "update_section", sectionId: "hero", props: { id: "hero", type: "hero", heading: "Same id fine" } }]));
});

test("invalid merged section is rejected (bad enum, too long, bad URL, wrong type of value)", () => {
  const s = makeSpec();
  bad(applyEditOps(s, [{ op: "update_section", sectionId: "grid", props: { columns: 5 } }]));
  bad(applyEditOps(s, [{ op: "update_section", sectionId: "hero", props: { heading: "x".repeat(91) } }]));
  bad(applyEditOps(s, [{ op: "update_section", sectionId: "hero", props: { primaryCta: { label: "Go", action: { kind: "link", href: "javascript:alert(1)" } } } }]));
  bad(applyEditOps(s, [{ op: "update_section", sectionId: "hero", props: { variant: "gigantic" } }]));
  bad(applyEditOps(s, [{ op: "update_section", sectionId: "hero", props: { heading: 42 } }]));
});

test("unknown property is an error, not a silent no-op", () => {
  const e = bad(applyEditOps(makeSpec(), [{ op: "update_section", sectionId: "hero", props: { backgroundColor: "#000000" } }]));
  assert.match(e[0].message, /unknown field.*backgroundColor/);
});

test("props meant for another section type are rejected (columns on a hero)", () => {
  bad(applyEditOps(makeSpec(), [{ op: "update_section", sectionId: "hero", props: { columns: 4 } }]));
});

test("atomic: one bad op rejects the whole batch and the spec is unchanged", () => {
  const s = makeSpec();
  const snapshot = structuredClone(s);
  const r = applyEditOps(s, [
    { op: "update_section", sectionId: "hero", props: { heading: "Changed" } },
    { op: "remove_section", sectionId: "reviews" },
    { op: "update_section", sectionId: "does-not-exist", props: { heading: "x" } },
  ]);
  const errors = bad(r);
  assert.equal(errors[0].opIndex, 2);
  assert.deepEqual(s, snapshot);
});

test("atomic: failure in whole-spec validation after valid individual ops also rejects", () => {
  const s = makeSpec();
  const r = applyEditOps(s, [{ op: "add_section", pageId: "home", afterSectionId: null, section: { ...FAQ, id: "reviews" } }]);
  assert.match(bad(r)[0].message, /unique/);
});

test("input spec is never mutated, on success or failure, and output is a distinct object", () => {
  const s = makeSpec();
  const snapshot = structuredClone(s);
  const out = ok(
    applyEditOps(s, [
      { op: "update_section", sectionId: "hero", props: { heading: "Changed" } },
      { op: "set_theme_palette", palette: { primary: "#0b2a6f" } },
      { op: "move_section", sectionId: "contact", afterSectionId: null },
      { op: "update_site", contact: { social: [{ network: "instagram", url: "https://instagram.com/x" }] } },
    ]),
  );
  assert.deepEqual(s, snapshot);
  assert.notEqual(out, s);
  assert.notEqual(out.pages, s.pages);
  out.pages[0].sections.length = 0; // mutate output: input must stay intact
  assert.deepEqual(s, snapshot);
  applyEditOps(s, [{ op: "remove_section", sectionId: "nope" }]);
  assert.deepEqual(s, snapshot);
});

test("empty ops and malformed ops fail cleanly", () => {
  const s = makeSpec();
  bad(applyEditOps(s, []));
  assert.match(bad(applyEditOps(s, [{ op: "format_disk" }]))[0].message, /malformed/);
  bad(applyEditOps(s, ["update_section"]));
  bad(applyEditOps(s, [null]));
  bad(applyEditOps(s, [{ op: "update_section", sectionId: "Bad Id!", props: {} }]));
});

test("op chain sees earlier ops (add then edit the new section)", () => {
  const out = ok(
    applyEditOps(makeSpec(), [
      { op: "add_section", pageId: "home", afterSectionId: "grid", section: FAQ },
      { op: "update_section", sectionId: "faq", props: { heading: "Delivery" } },
      { op: "move_section", sectionId: "faq", afterSectionId: "contact" },
    ]),
  );
  assert.deepEqual(ids(out).slice(-2), ["contact", "faq"]);
  assert.equal((out.pages[0].sections.at(-1) as { heading: string }).heading, "Delivery");
});

// ---------- history ----------

test("history: commit, undo, redo, redo cleared by new commit", () => {
  let h = createHistory(1, "start");
  assert.equal(canUndo(h), false);
  h = commit(h, 2, "two");
  h = commit(h, 3, "three");
  assert.equal(h.present.state, 3);
  h = undo(h);
  assert.equal(h.present.state, 2);
  assert.equal(canRedo(h), true);
  h = undo(h);
  assert.equal(h.present.state, 1);
  assert.equal(undo(h), h); // nothing to undo: same object
  h = redo(h);
  assert.equal(h.present.state, 2);
  h = commit(h, 9, "nine"); // branching drops the redo stack
  assert.equal(canRedo(h), false);
  assert.equal(redo(h), h);
  h = undo(h);
  assert.equal(h.present.state, 2);
});

test("history: capped at 50 undo steps, oldest dropped", () => {
  let h = createHistory(0);
  for (let i = 1; i <= HISTORY_CAP + 20; i++) h = commit(h, i, `n${i}`);
  assert.equal(h.past.length, HISTORY_CAP);
  assert.equal(h.present.state, HISTORY_CAP + 20);
  for (let i = 0; i < HISTORY_CAP; i++) h = undo(h);
  assert.equal(h.present.state, 20); // states 0..19 fell off the end
  assert.equal(canUndo(h), false);
});

test("history + engine: undo restores the exact previous spec", () => {
  const s0 = makeSpec();
  let h = createHistory(s0);
  const s1 = ok(applyEditOps(h.present.state, [{ op: "update_section", sectionId: "hero", props: { heading: "One" } }]));
  h = commit(h, s1, "one");
  h = undo(h);
  assert.deepEqual(h.present.state, s0);
  h = redo(h);
  assert.deepEqual(h.present.state, s1);
});
