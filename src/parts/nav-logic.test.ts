// Run: npx tsx --test src/parts/nav-logic.test.ts   (the pure rules of <luran-nav>; the element itself: src/parts/parts.browser.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { isCurrentPage, navBreakpoint, navLabel, navMode } from "./nav-logic";

test("navBreakpoint: 600 to 1200, default 860, junk falls back", () => {
  assert.equal(navBreakpoint(null), 860);
  assert.equal(navBreakpoint("1000"), 1000);
  assert.equal(navBreakpoint("100"), 600);
  assert.equal(navBreakpoint("99999"), 1200);
  assert.equal(navBreakpoint("wide"), 860);
});

test("navLabel: clipped plain text, default Menu", () => {
  assert.equal(navLabel(undefined), "Menu");
  assert.equal(navLabel("  "), "Menu");
  assert.equal(navLabel("Site menu"), "Site menu");
  assert.equal(navLabel("x".repeat(60)).length, 30);
});

test("navMode follows the media query", () => {
  assert.equal(navMode(true), "mobile");
  assert.equal(navMode(false), "desktop");
});

test("isCurrentPage: same path only, trailing slash, query and fragment ignored, never another site", () => {
  assert.equal(isCurrentPage("/", "/"), true);
  assert.equal(isCurrentPage("/menu", "/menu/"), true);
  assert.equal(isCurrentPage("/menu/", "/menu"), true);
  assert.equal(isCurrentPage("/menu#top", "/menu"), true);
  assert.equal(isCurrentPage("/menu?x=1", "/menu"), true);
  assert.equal(isCurrentPage("/about", "/menu"), false);
  assert.equal(isCurrentPage("/services/legal", "/services"), false);
  assert.equal(isCurrentPage("//evil.example/menu", "/menu"), false);
  assert.equal(isCurrentPage("https://x.example/menu", "/menu"), false);
  assert.equal(isCurrentPage("mailto:a@b.co", "/"), false);
  assert.equal(isCurrentPage("#story", "/"), false);
  assert.equal(isCurrentPage(null, "/"), false);
});
