// Run: npx tsx --test "src/secure/*.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import { secureCss, secureCssFile, securePage } from "./page";
import { defaultTheme, type ShopTheme } from "./theme";

const ORIGIN = "https://shop.sites.test";
const full: ShopTheme = {
  name: "Adire & Co.",
  color: "#1f4d3a",
  onColor: "#ffffff",
  fontFamily: "Fraunces",
  fontsHref: "https://fonts.googleapis.com/css2?family=Fraunces:wght@400&display=swap",
  logoUrl: "https://res.cloudinary.com/x/logo.png",
  links: [{ label: "Shop", href: `${ORIGIN}/shop` }],
  home: `${ORIGIN}/`,
};

test("the shell: stylesheet from this host, the shop's name, logo and links, the body as given", () => {
  const html = securePage(full, { title: "Checkout", body: "<h1>Checkout</h1>" });
  assert.match(html, /^<!doctype html>/);
  assert.ok(html.includes("<title>Checkout | Adire &amp; Co.</title>"));
  assert.ok(html.includes(`<link rel="stylesheet" href="/_luran/${secureCssFile(full)}">`));
  assert.ok(html.includes('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:wght@400&amp;display=swap">'));
  assert.ok(html.includes('<meta name="robots" content="noindex">'));
  assert.ok(html.includes(`<a class="brand" href="${ORIGIN}/">`));
  assert.ok(html.includes('<img class="logo" src="https://res.cloudinary.com/x/logo.png" alt="">'));
  assert.ok(html.includes(`<a href="${ORIGIN}/shop">Shop</a>`));
  assert.ok(html.includes("<main>\n<h1>Checkout</h1>\n</main>"));
});

test("no script, no inline style, no event handler: the page runs nothing", () => {
  for (const t of [full, defaultTheme(ORIGIN)]) {
    const html = securePage(t, { title: "x", body: "" });
    assert.ok(!/<script|<style|\sstyle=|\son[a-z]+=|javascript:/i.test(html), html);
  }
});

test("every value is escaped", () => {
  const evil = `"><script>alert(1)</script>`;
  const t: ShopTheme = { ...full, name: evil, logoUrl: evil, fontsHref: null, links: [{ label: evil, href: evil }], home: evil };
  const html = securePage(t, { title: evil, body: "" });
  assert.ok(!html.includes("<script>"), html);
  assert.ok(!html.includes(evil), html);
  assert.ok(html.includes("&lt;script&gt;"));
});

test("the stylesheet carries the colour and font, and its name carries its content", () => {
  const css = secureCss(full);
  assert.ok(css.includes("--brand:#1f4d3a"));
  assert.ok(css.includes("--on-brand:#ffffff"));
  assert.ok(css.includes('"Fraunces"'));
  assert.match(secureCssFile(full), /^secure\.[0-9a-f]{12}\.css$/);
  assert.equal(secureCssFile(full), secureCssFile({ ...full, name: "other" }), "the name is not in the stylesheet");
  assert.notEqual(secureCssFile(full), secureCssFile({ ...full, color: "#000000" }));
  assert.ok(!/url\(|@import|expression/i.test(css));
});

test("a theme that did not come from shopTheme still cannot write css", () => {
  const css = secureCss({ ...full, color: "red;}body{display:none", onColor: "#fff}x{", fontFamily: 'a";}body{display:none' });
  assert.ok(!css.includes("display:none"), css);
  assert.ok(!css.includes("x{"));
  assert.ok(css.includes("--brand:#1f2937"));
});

test("a page may ask to be reloaded: whole seconds and an escaped address, in the head", () => {
  const t = defaultTheme("https://shop.sites.test");
  const html = securePage(t, { title: "x", body: "", refresh: { seconds: 5, url: '/_luran/checkout/return?reference=a&n=1"><script>' } });
  const head = html.slice(0, html.indexOf("</head>"));
  assert.ok(head.includes('<meta http-equiv="refresh" content="5;url=/_luran/checkout/return?reference=a&amp;n=1&quot;&gt;&lt;script&gt;">'), head);
  assert.ok(!securePage(t, { title: "x", body: "" }).includes("http-equiv"));
});
