// Run: npx tsx --test src/bundle/assemble.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assembleDocument, assembleNotFound, fallbackArt, findPage, hashText, normalizePagePath, parsePhotoCredits, type AssembleCtx } from "./assemble";
import { googleFontsHref } from "./fonts";
import { validateBundle, type Bundle } from "./schema";

const load = (name: string): Bundle => {
  const r = validateBundle(JSON.parse(readFileSync(`fixtures/bundles/valid/${name}.json`, "utf8")).bundle);
  if (!r.ok) throw new Error("corpus invalid");
  return r.bundle;
};
const ctx: AssembleCtx = { origin: "https://shop.example", partsHash: "abcdef012345", preview: false };
const store = load("store-fashion");

test("assembleDocument wraps each section with id and data-luran-section", () => {
  const { html } = assembleDocument(store, "/", ctx)!;
  for (const s of store.pages[0].sections) {
    assert.ok(html.includes(`<section id="${s.id}" data-luran-section="${s.id}">`), s.id);
    if (!s.html.includes("<img")) assert.ok(html.includes(`<section id="${s.id}" data-luran-section="${s.id}">${s.html}</section>`), `${s.id} markup is unchanged`);
  }
  // sections sit inside <main>, header and footer outside it
  const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
  assert.ok(main.includes('id="hero"') && !main.includes('id="site-header"') && !main.includes('id="site-footer"'));
  assert.ok(html.indexOf('id="site-header"') < html.indexOf("<main") && html.indexOf("</main>") < html.indexOf('id="site-footer"'));
});

test("css and js are external same-origin files, never inline", () => {
  const { html, cssHash, jsHash } = assembleDocument(store, "/", ctx)!;
  assert.equal(cssHash, hashText(store.css));
  assert.match(cssHash, /^[0-9a-f]{12}$/);
  assert.ok(html.includes(`<link rel="stylesheet" href="/_luran/site.${cssHash}.css">`));
  assert.ok(html.includes(`<script src="/_luran/site.${jsHash}.js" defer></script>`));
  assert.ok(html.includes(`<script src="/_luran/parts.abcdef012345.js" defer></script>`));
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), "no inline script");
  assert.ok(!html.includes("<style"), "no <style> element");
  assert.ok(!html.includes(store.css.slice(0, 60)), "the css text is not in the page");
  assert.ok(!html.includes(store.js.slice(0, 60)), "the js text is not in the page");
});

test("an empty js produces no script tag for it", () => {
  const b = { ...store, js: "" };
  const { html } = assembleDocument(b, "/", ctx)!;
  assert.ok(!html.includes("/_luran/site.") || !html.includes(".js\" defer></script>") || html.includes("parts."));
  assert.equal((html.match(/<script /g) ?? []).length, 1, "only the parts runtime");
});

test("head: title, description, canonical, og, lang, theme colour, viewport", () => {
  const p = store.pages[1];
  const { html } = assembleDocument(store, p.path, ctx)!;
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes(`<html lang="en">`));
  assert.ok(html.includes(`<title>Shop | Adire &amp; Co.</title>`));
  assert.ok(html.includes(`<meta name="description" content="${p.description}">`));
  assert.ok(html.includes(`<link rel="canonical" href="https://shop.example/shop">`));
  assert.ok(html.includes(`<meta property="og:title" content="Shop | Adire &amp; Co.">`));
  assert.ok(html.includes(`<meta property="og:url" content="https://shop.example/shop">`));
  assert.ok(html.includes(`<meta name="theme-color" content="#1f4d3a">`));
  assert.ok(html.includes(`<meta name="viewport" content="width=device-width, initial-scale=1">`));
  assert.ok(html.includes(`<link rel="canonical" href="https://shop.example/">`) === false);
  assert.ok(assembleDocument(store, "/", ctx)!.html.includes(`<link rel="canonical" href="https://shop.example/">`));
});

test("meta text is escaped: a title with markup cannot break out", () => {
  const b: Bundle = structuredClone(store);
  b.pages[0].title = `Hi"><script>alert(1)</script>`;
  b.meta.description = `x" onload="alert(1)`;
  const { html } = assembleDocument(b, "/", ctx)!;
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes(`onload="alert(1)"`));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

test("Google Fonts link only for allow-listed families found in the css, only on fonts.googleapis.com", () => {
  const href = googleFontsHref(`h1{font-family:"Fraunces",serif}body{font:17px/1.6 "Inter",sans-serif} .x{font-family:'Evil Font', Comic Neue}`);
  assert.ok(href && href.startsWith("https://fonts.googleapis.com/css2?"));
  assert.ok(href.includes("family=Fraunces") && href.includes("family=Inter"));
  assert.ok(!href.includes("Evil"));
  assert.equal(googleFontsHref("body{margin:0;font-family:system-ui,sans-serif}"), null);
  const { html } = assembleDocument(store, "/", ctx)!;
  assert.ok(html.includes(`<link rel="preconnect" href="https://fonts.googleapis.com">`));
  const links = [...html.matchAll(/<link[^>]+href="(https?:[^"]+)"/g)].map((m) => m[1]);
  for (const l of links) assert.ok(/^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|shop\.example)(\/|$)/.test(l), l);
});

test("image slots: a slot with no source gets the neutral pattern, never an empty box", () => {
  const { html } = assembleDocument(store, "/", ctx)!;
  const img = /<img[^>]*data-slot="hero-image"[^>]*>/.exec(html)![0];
  assert.ok(img.includes('src="data:image/svg+xml'), img);
  assert.ok(img.includes('alt="A model wearing a hand-dyed indigo adire shirt"'), img);
  assert.ok(img.includes('loading="lazy"') || img.includes('fetchpriority'), img);
});

test("image slots: a Cloudinary upload is used, any other host is refused", () => {
  const b: Bundle = structuredClone(store);
  b.assets[0].source = { kind: "upload", ref: "https://res.cloudinary.com/demo/image/upload/v1/hero.jpg" };
  b.assets[1].source = { kind: "upload", ref: "https://evil.test/x.jpg" };
  const a = assembleDocument(b, "/", ctx)!.html;
  assert.ok(/<img[^>]*data-slot="hero-image"[^>]*src="https:\/\/res\.cloudinary\.com\/demo\/image\/upload\/v1\/hero\.jpg"/.test(a) || /<img[^>]*src="https:\/\/res\.cloudinary\.com\/demo[^"]*"[^>]*data-slot="hero-image"/.test(a));
  const c = assembleDocument(b, "/about", ctx)!.html;
  assert.ok(!c.includes("evil.test"));
  assert.ok(/<img[^>]*data-slot="story-image"[^>]*>/.exec(c)![0].includes("data:image/svg+xml"));
});

test("an img that already carries a src keeps no foreign src: data-slot always wins", () => {
  const b: Bundle = structuredClone(store);
  b.pages[0].sections[0].html = `<img data-slot="hero-image" src="https://evil.test/track.png" alt="x">`;
  const html = assembleDocument(b, "/", ctx)!.html;
  assert.ok(!html.includes("evil.test"));
});

test("no \"Powered by Luran\" mark is added to a published page", () => {
  assert.ok(!/powered by/i.test(assembleDocument(store, "/", ctx)!.html));
});

test("preview mode: noindex and the bridge script; published pages carry no bridge", () => {
  const pub = assembleDocument(store, "/", ctx)!.html;
  assert.ok(!pub.includes("preview-bridge") && !pub.includes('name="robots" content="noindex'));
  const pv = assembleDocument(store, "/", { ...ctx, preview: true })!.html;
  assert.ok(pv.includes(`<script src="/_luran/preview-bridge.js" defer></script>`));
  assert.ok(pv.includes('name="robots" content="noindex, nofollow"'));
});

test("path matching: unknown path is not the home page", () => {
  assert.equal(assembleDocument(store, "/nope", ctx), null);
  assert.equal(findPage(store, "/shop")?.path, "/shop");
  assert.equal(findPage(store, "/nope"), undefined);
  assert.equal(normalizePagePath([]), "/");
  assert.equal(normalizePagePath(["shop"]), "/shop");
  assert.equal(normalizePagePath(["shop", ""]), "/shop", "a trailing slash is the same page");
  assert.equal(normalizePagePath(["Shop"]), null, "case matters: paths are lowercase");
  assert.equal(normalizePagePath(["..", "x"]), null);
  assert.equal(normalizePagePath(["a b"]), null);
  assert.equal(normalizePagePath(["a", "b", "c"]), null);
});

test("the 404 page keeps the site's own header, footer and css", () => {
  const { html } = assembleNotFound(store, ctx);
  assert.ok(html.includes('id="site-header"') && html.includes('id="site-footer"'));
  assert.ok(html.includes("Page not found"));
  assert.ok(html.includes('name="robots" content="noindex'));
});

test("the four corpus sites assemble on every page", () => {
  for (const n of ["store-fashion", "portfolio-developer", "law-firm", "restaurant"]) {
    const b = load(n);
    for (const p of b.pages) assert.ok(assembleDocument(b, p.path, ctx), `${n} ${p.path}`);
  }
});

test("the widget scripts are on a published page only when asked for, in order, and never in a preview", () => {
  const b = load("restaurant");
  const chat = { ...b, pages: b.pages.map((p, i) => (i === 0 ? { ...p, sections: [...p.sections, { id: "talk", html: '<luran-chat prompt="Hi" label="Chat"></luran-chat>' }] } : p)) };
  const html = (over: Partial<AssembleCtx>) => assembleDocument(chat, "/", { origin: "https://x.test", partsHash: "0123456789ab", preview: false, ...over })!.html;
  assert.ok(!html({}).includes("widget"));
  const on = html({ widget: true });
  assert.ok(on.indexOf('<script src="/_luran/widget.js" defer>') >= 0 && on.indexOf("widget.js") < on.indexOf("widget-init.js") && on.indexOf("widget-init.js") < on.indexOf("parts.0123456789ab.js"), "widget, its init, then parts");
  assert.ok(!html({ widget: true, preview: true }).includes("widget"));
});

test("the widget loads only on the pages that place <luran-chat>, header and footer included", () => {
  const b = load("restaurant");
  const open = { origin: "https://x.test", partsHash: "0123456789ab", preview: false, widget: true } as const;
  const chat = '<luran-chat prompt="Hi" label="Chat"></luran-chat>';
  const withChatOn = (i: number): Bundle => ({ ...b, pages: b.pages.map((p, k) => (k === i ? { ...p, sections: [...p.sections, { id: "talk", html: chat }] } : p)) });
  const one = withChatOn(0);
  assert.ok(assembleDocument(one, one.pages[0].path, open)!.html.includes("widget.js"));
  if (one.pages.length > 1) assert.ok(!assembleDocument(one, one.pages[1].path, open)!.html.includes("widget.js"), "a page without the part loads no widget");
  assert.ok(!assembleDocument(b, b.pages[0].path, open)!.html.includes("widget.js"), "a site without the part loads none anywhere");
  const inFooter: Bundle = { ...b, layout: { ...b.layout, footer: { id: "site-footer", html: `<p>Hi</p>${chat}` } } };
  for (const p of inFooter.pages) assert.ok(assembleDocument(inFooter, p.path, open)!.html.includes("widget.js"), `footer chat reaches ${p.path}`);
  assert.ok(assembleNotFound(inFooter, open).html.includes("widget.js"));
  assert.ok(!assembleDocument(b, "/", { ...open, widget: false })!.html.includes("widget.js"));
});

test("fallback art: designed, deterministic per slot, varied across slots, and self-contained", () => {
  const a = fallbackArt("hero-image");
  assert.equal(a, fallbackArt("hero-image"), "same slot, same art");
  const names = ["hero-image", "story-image", "gallery-one", "gallery-two", "menu-photo", "about-photo", "team-photo", "work-one"];
  const arts = new Set(names.map(fallbackArt));
  assert.ok(arts.size >= 7, "different slots get different art");
  for (const art of arts) {
    assert.ok(art.startsWith("data:image/svg+xml,%3Csvg%20xmlns%3D%22http"), "still a data: SVG, so QA counts the slot as unfilled");
    const svg = decodeURIComponent(art.slice("data:image/svg+xml,".length));
    assert.ok(/<linearGradient/.test(svg) && /<radialGradient/.test(svg), "a gradient composition, not the striped placeholder");
    assert.ok(!/(href|src)=|url\(\s*["']?(https?:|\/\/)|<script|<image|<foreignObject/i.test(svg), "no external references or active content");
    assert.ok(art.length < 2500, `small (${art.length})`);
  }
  assert.ok(!decodeURIComponent(a).includes('id="p"'), "not the old stripes");
});

test("image slots: an empty slot shows its own fallback art, and a bound picture still wins", () => {
  const b: Bundle = structuredClone(store);
  const html = assembleDocument(b, "/", ctx)!.html;
  const img = /<img[^>]*data-slot="hero-image"[^>]*>/.exec(html)![0];
  assert.ok(img.includes(`src="${fallbackArt("hero-image")}"`), "art is seeded by the slot name");
  b.assets[0].source = { kind: "upload", ref: "https://res.cloudinary.com/demo/image/upload/v1/hero.jpg" };
  assert.ok(!assembleDocument(b, "/", ctx)!.html.includes(fallbackArt("hero-image")));
});

// ---------------------------------------------------------------- hotlinked stock photos and their credit line
const UNSPLASH_PHOTO = "https://images.unsplash.com/photo-1506905925346?ixid=M3w3OTA0NjF8MHwxfHNlYXJjaHwx&w=1600&q=80";
const CREDIT = { provider: "unsplash", photographer: "Ada Lens", photographerUrl: "https://unsplash.com/@ada?utm_source=luran&utm_medium=referral", pageUrl: "https://unsplash.com/photos/u1?utm_source=luran&utm_medium=referral", slots: ["hero-image"] };

test("image slots: an images.unsplash.com photo is hotlinked, any other Unsplash-looking address is refused", () => {
  const b: Bundle = structuredClone(store);
  b.assets[0].source = { kind: "upload", ref: UNSPLASH_PHOTO };
  b.assets[1].source = { kind: "upload", ref: "https://images.unsplash.com.evil.test/photo-1?ixid=a" };
  const a = assembleDocument(b, "/", ctx)!.html;
  assert.ok(a.includes(`src="${UNSPLASH_PHOTO.replace(/&/g, "&amp;")}"`) || a.includes(`src="${UNSPLASH_PHOTO}"`));
  const c = assembleDocument(b, "/about", ctx)!.html;
  assert.ok(!c.includes("evil.test"));
  b.assets[0].source = { kind: "upload", ref: "http://images.unsplash.com/photo-1?ixid=a" };
  assert.ok(!assembleDocument(b, "/", ctx)!.html.includes("http://images.unsplash.com"));
  b.assets[0].source = { kind: "upload", ref: "https://images.unsplash.com/photo-1?ixid=a\"onerror=alert(1)" };
  assert.ok(!assembleDocument(b, "/", ctx)!.html.includes("onerror"));
});

const heroImg = (html: string) => /<img[^>]*data-slot="hero-image"[^>]*>(<span data-luran-credit[^>]*>.*?<\/span>)?/.exec(html)!;

test("an Unsplash picture carries its own credit on the image; the page has no footer credit line", () => {
  const b: Bundle = structuredClone(store);
  b.assets[0].source = { kind: "upload", ref: UNSPLASH_PHOTO };
  const withCredit: AssembleCtx = { ...ctx, photoCredits: parsePhotoCredits([CREDIT]) };
  const home = assembleDocument(b, "/", withCredit)!.html;
  assert.ok(!home.includes("data-luran-photo-credits") && !home.includes("Photos:"), "the old footer line is gone");
  const [img, label] = heroImg(home);
  assert.ok(/style="anchor-name:--lp-[a-z0-9-]+-\d+"/.test(img), "the image names itself as the anchor");
  assert.ok(label, "the label sits right after its image");
  const anchor = /anchor-name:(--[a-z0-9-]+)/.exec(img)![1];
  assert.ok(label.includes(`style="position-anchor:${anchor}"`), "and points at that image");
  assert.ok(label.includes('Photo by <a href="https://unsplash.com/@ada?utm_source=luran&amp;utm_medium=referral" target="_blank" rel="noopener noreferrer">Ada Lens</a> on <a href="https://unsplash.com/?utm_source=luran&amp;utm_medium=referral" target="_blank" rel="noopener noreferrer">Unsplash</a>'));
  // the stylesheet that shows it on hover and focus is in the head, once
  assert.equal(home.split("data-luran-credit-css").length - 1, 1);
  assert.ok(home.indexOf("data-luran-credit-css") < home.indexOf("</head>"));
  // the page that does not show hero-image, a bundle without credits, and a slot that lost its picture have no label and no stylesheet
  const hero = b.pages.find((p) => !p.sections.some((s) => s.html.includes('data-slot="hero-image"')))!;
  assert.ok(!assembleDocument(b, hero.path, withCredit)!.html.includes("data-luran-credit"));
  assert.ok(!assembleDocument(b, "/", ctx)!.html.includes("data-luran-credit"));
  b.assets[0].source = { kind: "none" };
  assert.ok(!assembleDocument(b, "/", withCredit)!.html.includes("data-luran-credit"));
});

test("no credit label for Pixabay, an owner upload or an AI picture; an old bundle with only site-level credits renders, with no footer line", () => {
  const b: Bundle = structuredClone(store);
  const pix = parsePhotoCredits([{ provider: "pixabay", photographer: "Pix Er", photographerUrl: "https://pixabay.com/users/Pix%20Er-99/", pageUrl: "https://pixabay.com/photos/desk-7/", slots: ["hero-image"] }]);
  b.assets[0].source = { kind: "upload", ref: "https://res.cloudinary.com/demo/image/upload/v1/hero.jpg" };
  for (const kind of ["upload", "generated"] as const) {
    b.assets[0].source = { kind, ref: "https://res.cloudinary.com/demo/image/upload/v1/hero.jpg" };
    // a stale Unsplash credit on a slot that now holds the owner's own or an AI picture shows nothing
    assert.ok(!assembleDocument(b, "/", { ...ctx, photoCredits: parsePhotoCredits([CREDIT]) })!.html.includes("data-luran-credit"));
  }
  b.assets[0].source = { kind: "upload", ref: UNSPLASH_PHOTO };
  const html = assembleDocument(b, "/", { ...ctx, photoCredits: pix })!.html;
  assert.ok(!html.includes("data-luran-credit") && !html.includes("data-luran-photo-credits") && !html.includes("Pixabay"));
  assert.ok(html.includes(UNSPLASH_PHOTO.replace(/&/g, "&amp;")) || html.includes(UNSPLASH_PHOTO), "the picture itself still shows");
});

test("a picture used several times has a credit on each of its own images and nowhere else", () => {
  const b: Bundle = structuredClone(store);
  b.assets[0].source = { kind: "upload", ref: UNSPLASH_PHOTO };
  const sections = [{ id: "dup-a", html: '<div><img data-slot="hero-image" class="x" style="object-fit:cover;"><img data-slot="hero-image"></div><p>text</p>' }];
  b.pages[0].sections = sections;
  const html = assembleDocument(b, "/", { ...ctx, photoCredits: parsePhotoCredits([CREDIT]) })!.html;
  assert.equal(html.split("<span data-luran-credit").length - 1, 2);
  const names = [...html.matchAll(/anchor-name:(--lp-[a-z0-9-]+)/g)].map((m) => m[1]);
  assert.equal(new Set(names).size, 2, "each image is its own anchor");
  assert.ok(html.includes('style="object-fit:cover;anchor-name:'), "an existing inline style is kept");
  assert.ok(/<\/div><p>text<\/p>/.test(html), "nothing else in the section moved");
});

test("an image inside a link, a button or a picture gets its label after the wrapper, never inside it", () => {
  const b: Bundle = structuredClone(store);
  b.assets[0].source = { kind: "upload", ref: UNSPLASH_PHOTO };
  const html0 = (inner: string) => {
    b.pages[0].sections = [{ id: "wrapped", html: inner }];
    return assembleDocument(b, "/", { ...ctx, photoCredits: parsePhotoCredits([CREDIT]) })!.html;
  };
  for (const tag of ["a href=\"/x\"", "button type=\"button\"", "picture"]) {
    const name = tag.split(" ")[0];
    const html = html0(`<${tag}><img data-slot="hero-image"></${name}><p>after</p>`);
    const section = /<section id="wrapped"[^>]*>([\s\S]*?)<\/section>/.exec(html)![1];
    assert.ok(/<\/(a|button|picture)><span data-luran-credit/.test(section), `${name}: label follows the closing tag`);
    assert.ok(section.indexOf("data-luran-credit") > section.indexOf(`</${name}>`), `${name}: nothing nested`);
  }
});

test("photo credits: only a known provider, a plain name and links on that provider's own site survive", () => {
  const ok = parsePhotoCredits([CREDIT, { provider: "pixabay", photographer: "Pix Er", photographerUrl: "https://pixabay.com/users/Pix%20Er-99/", pageUrl: "https://pixabay.com/photos/desk-7/", slots: ["a"] }]);
  assert.equal(ok.length, 2);
  const bad = parsePhotoCredits([
    { ...CREDIT, provider: "shutterstock" },
    { ...CREDIT, photographer: "" },
    { ...CREDIT, photographer: "x".repeat(121) },
    { ...CREDIT, photographerUrl: "javascript:alert(1)", pageUrl: "https://evil.test/p" },
    "nope",
    null,
  ]);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].photographerUrl, "");
  assert.equal(bad[0].pageUrl, "");
  assert.deepEqual(parsePhotoCredits(undefined), []);
  assert.deepEqual(parsePhotoCredits({}), []);
});

test("the credit label cannot inject markup", () => {
  const b: Bundle = structuredClone(store);
  b.assets[0].source = { kind: "upload", ref: UNSPLASH_PHOTO };
  const html = assembleDocument(b, "/", { ...ctx, photoCredits: parsePhotoCredits([{ ...CREDIT, photographer: '<img src=x onerror=alert(1)>' }]) })!.html;
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
});
