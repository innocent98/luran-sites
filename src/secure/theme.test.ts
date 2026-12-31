// Run: npx tsx --test "src/secure/*.test.ts"
// What a secure page may take from the tenant's bundle: a name, a colour, a font name, a logo and a few same-site links. Nothing else.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bundle } from "@/bundle/schema";
import { defaultTheme, shopTheme } from "./theme";

const ORIGIN = "https://shop.sites.test";

type Over = { title?: string; themeColor?: string; header?: string | null; css?: string; assets?: Bundle["assets"] };
const bundle = (o: Over = {}): Bundle => ({
  version: 1,
  meta: { title: o.title ?? "Adire & Co. | Hand-dyed fashion", description: "", lang: "en", ...(o.themeColor === undefined ? {} : { themeColor: o.themeColor }) },
  layout: { header: o.header === null ? null : { id: "head", html: o.header ?? "<a href='/shop'>Shop</a>" }, footer: null },
  pages: [{ path: "/", title: "Home", description: "", sections: [{ id: "hero", html: "<h1>Hi</h1>" }] }],
  css: o.css ?? "",
  js: "",
  assets: o.assets ?? [],
});
const theme = (o: Over = {}) => shopTheme(bundle(o), ORIGIN);

test("the plain case", () => {
  const t = theme({
    themeColor: "#1f4d3a",
    css: 'h1{font-family:"Fraunces",serif}body{font-family:Inter,sans-serif}',
    header: '<a class="brand" href="/"><img src="https://res.cloudinary.com/x/image/upload/logo.png" alt="">Adire</a><nav><a href="/shop">Shop</a><a href="/about">Our <em>story</em></a><a href="/#order">Order</a></nav>',
  });
  assert.equal(t.name, "Adire & Co.");
  assert.equal(t.color, "#1f4d3a");
  assert.equal(t.onColor, "#ffffff");
  assert.equal(t.fontFamily, "Fraunces");
  assert.equal(t.fontsHref, "https://fonts.googleapis.com/css2?family=Fraunces:wght@400;500;600;700&display=swap");
  assert.equal(t.logoUrl, "https://res.cloudinary.com/x/image/upload/logo.png");
  assert.equal(t.home, `${ORIGIN}/`);
  assert.deepEqual(t.links, [
    { label: "Shop", href: `${ORIGIN}/shop` },
    { label: "Our story", href: `${ORIGIN}/about` },
    { label: "Order", href: `${ORIGIN}/#order` },
  ]);
});

test("nothing to take: the defaults", () => {
  const t = theme({ header: null });
  assert.equal(t.color, "#1f2937");
  assert.equal(t.onColor, "#ffffff");
  assert.equal(t.fontFamily, null);
  assert.equal(t.fontsHref, null);
  assert.equal(t.logoUrl, null);
  assert.deepEqual(t.links, []);
  assert.deepEqual(defaultTheme(ORIGIN), { name: "Shop", color: "#1f2937", onColor: "#ffffff", fontFamily: null, fontsHref: null, logoUrl: null, links: [], home: `${ORIGIN}/` });
});

test("a colour is #rgb or #rrggbb and nothing else", () => {
  assert.equal(theme({ themeColor: "#FfF" }).color, "#FfF");
  assert.equal(theme({ themeColor: "#FfF" }).onColor, "#111111", "dark text on a light colour");
  for (const bad of ["red;}", "red", "#12", "#1234", "#1234567", "#fff;}body{display:none", "#fff\n", "url(//evil)", "rgb(0,0,0)", "var(--x)"])
    assert.equal(theme({ themeColor: bad }).color, "#1f2937", JSON.stringify(bad));
});

test("a font is an allow-listed Google family, never text from the stylesheet", () => {
  for (const css of ['body{font-family:"Evil\\"}body{x:y"}', "body{font-family:Comic Sans MS}", "@import url(https://evil.example/x.css);", "body{font-family:x;}</style><script>"]) {
    const t = theme({ css });
    assert.equal(t.fontFamily, null, css);
    assert.equal(t.fontsHref, null, css);
  }
});

test("the logo is the header's FIRST image, only from an allowed image host", () => {
  const logo = (header: string, assets?: Bundle["assets"]) => theme({ header, assets }).logoUrl;
  assert.equal(logo('<img src="https://images.unsplash.com/photo-1?ixid=a&amp;w=100">'), "https://images.unsplash.com/photo-1?ixid=a&w=100");
  assert.equal(logo("<img src='https://cdn.pixabay.com/a/b.png'>"), "https://cdn.pixabay.com/a/b.png");
  for (const bad of [
    "https://evil.example/logo.png",
    "http://res.cloudinary.com/x.png",
    "//res.cloudinary.com/x.png",
    "https://res.cloudinary.com.evil.example/x.png",
    "https://res.cloudinary.com@evil.example/x.png",
    "javascript:alert(1)",
    "data:image/svg+xml,<svg/>",
    "/logo.png",
  ])
    assert.equal(logo(`<img src="${bad}">`), null, bad);
  assert.equal(logo('<img src="/a.png"><img src="https://res.cloudinary.com/x.png">'), null, "only the first image counts");
  assert.equal(logo('<!-- <img src="https://res.cloudinary.com/old.png"> --><p>no image</p>'), null);
});

test("a logo in an image slot comes from the slot, never from the markup", () => {
  const header = '<img data-slot="logo" src="https://res.cloudinary.com/markup.png">';
  const slot = (source: Bundle["assets"][number]["source"]) => theme({ header, assets: [{ slot: "logo", alt: "", source }] }).logoUrl;
  assert.equal(slot({ kind: "upload", ref: "https://res.cloudinary.com/slot.png" }), "https://res.cloudinary.com/slot.png");
  assert.equal(slot({ kind: "generated", ref: "https://res.cloudinary.com/gen.png" }), "https://res.cloudinary.com/gen.png");
  assert.equal(slot({ kind: "upload", ref: "https://evil.example/x.png" }), null);
  assert.equal(slot({ kind: "none" }), null);
  assert.equal(slot({ kind: "offering", ref: "o1" }), null);
  assert.equal(theme({ header }).logoUrl, null, "a slot the bundle does not have");
});

test("links: at most six, same-site paths only, rewritten to the public origin", () => {
  const header = [
    '<a href="javascript:alert(1)">js</a>',
    '<a href="JaVaScRiPt:alert(1)">js2</a>',
    '<a href="&#106;avascript:alert(1)">js3</a>',
    '<a href="https://evil.example/">offsite</a>',
    '<a href="https://shop.sites.test/absolute">absolute</a>',
    '<a href="//evil.example/x">protocol-relative</a>',
    '<a href="/\\evil.example">backslash</a>',
    '<a href="/&#9;/evil.example">tab</a>',
    '<a href="mailto:a@b.co">mail</a>',
    '<a href="#top">anchor</a>',
    '<a href="relative">relative</a>',
    '<a href="/">Home</a>',
    '<a href="/icon-only"><svg></svg></a>',
    "<a>no href</a>",
    ...["a", "b", "c", "d", "e", "f", "g", "h"].map((x) => `<a href="/${x}?q=1&amp;r=2">Page ${x}</a>`),
  ].join("");
  const { links } = theme({ header });
  assert.deepEqual(
    links.map((l) => l.label),
    ["Page a", "Page b", "Page c", "Page d", "Page e", "Page f"],
  );
  assert.equal(links[0].href, `${ORIGIN}/a?q=1&r=2`);
  assert.ok(links.every((l) => new URL(l.href).origin === ORIGIN));
});

test("labels are plain text, short, and entities are read once", () => {
  const { links } = theme({ header: `<a href="/a">Ben &amp; Jo&rsquo;s &lt;b&gt;</a><a href="/b">${"x".repeat(200)}</a>` });
  assert.equal(links[0].label, "Ben & Jo\u2019s <b>");
  assert.equal(links[1].label.length, 40);
});

test("a hostile 40 KB header is read in no time", () => {
  for (const unit of ["<a ", "<a href=/x>", "<img ", "<!--", "<a href='/x'><b>", "a ="]) {
    const header = unit.repeat(Math.ceil(40_000 / unit.length));
    const start = performance.now();
    theme({ header });
    assert.ok(performance.now() - start < 500, `${JSON.stringify(unit)} took ${Math.round(performance.now() - start)} ms`);
  }
});

test("the name is the title before the first `|`, and never empty", () => {
  assert.equal(theme({ title: "Tobi Adeyemi" }).name, "Tobi Adeyemi");
  assert.equal(theme({ title: "| tagline" }).name, "Shop");
  assert.equal(theme({ title: " \u0007 " }).name, "Shop");
});
