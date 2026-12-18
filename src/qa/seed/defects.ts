/* eslint-disable @typescript-eslint/no-explicit-any -- injectors deliberately poke arbitrary spec fields; the renderer's zod parse is the validity gate */
/**
 * The seeded-defect catalogue. Each defect takes a CLEAN spec and returns a broken copy (or null when the site has
 * nothing to break), plus the finding codes a working checker must raise. Two kinds:
 *  - "spec": a mistake the generator/editor could really make (long unbreakable word, pale text, 404 link, bad alt...).
 *  - "dom":  a renderer/browser-level fault no spec can express (missing alt attribute, overlapping text, a crash);
 *            injected into the live DOM, SYNTHETIC, there to prove the check exists and fires.
 * Keep ids stable: the committed results are keyed by them.
 */
import type { Page } from "playwright-core";
import { contrastRatio, parseColor } from "../color";
import { FIXTURE_HOST } from "./fixtures";

type Spec = any; // the injectors poke arbitrary spec fields; the renderer's zod parse is the validity gate

export type DefectType = "overflow" | "contrast" | "alt-text" | "links" | "images" | "tap-target" | "layout" | "runtime";

export type Defect = {
  id: string;
  type: DefectType;
  kind: "spec" | "dom";
  description: string;
  /** Any ONE of these at warning or error level counts as detected. */
  expect: string[];
  /** The checker should block publish (error-level) for this defect. */
  shouldBlock: boolean;
  /** Section the defect lives in, when the injector knows it (used to check localisation). */
  apply?: (spec: Spec) => { spec: Spec; sectionId?: string } | null;
  mutateDom?: (page: Page) => Promise<void>;
  /** Browser-side predicate proving the defect actually reached the DOM (the renderer may neutralise a bad spec). */
  oracle?: string;
};


/** Browser-side: does any element matched by `sel` have effective contrast below `max` against its nearest opaque background? */
const lowContrastOracle = (sel: string, max: number) =>
  `(() => { const lum = (c) => { const m = c.match(/[\\d.]+/g).map(Number).map((v, i) => (c.startsWith('color(') && i < 3 ? v * 255 : v)); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); }; const bgOf = (e) => { for (; e; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; const m = b.match(/[\\d.]+/g); if (m && (m.length < 4 || Number(m[3]) > 0.9)) return b; } return 'rgb(255,255,255)'; }; return [...document.querySelectorAll(${JSON.stringify(sel)})].some((e) => { if (!e.checkVisibility() || ![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) return false; const a = lum(getComputedStyle(e).color); const b = lum(bgOf(e)); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) < ${max}; }); })()`;

const home = (s: Spec) => s.pages.find((p: any) => p.slug === "") ?? s.pages[0];
const clone = (s: Spec): Spec => structuredClone(s);

function images(spec: Spec): { img: { src: string; alt: string }; sectionId: string; sectionType: string }[] {
  const out: { img: { src: string; alt: string }; sectionId: string; sectionType: string }[] = [];
  for (const sec of home(spec).sections) {
    const add = (img: any) => img && out.push({ img, sectionId: sec.id, sectionType: sec.type });
    add(sec.image);
    for (const it of sec.items ?? []) add(it.image);
    for (const im of sec.images ?? []) add(im);
  }
  return out;
}

const UNBREAKABLE = "Supercalifragilisticexpialidocious_Unbreakable_Word_That_Never_Wraps";

function hex(rgb: { r: number; g: number; b: number }) {
  const h = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
  return `#${h(rgb.r)}${h(rgb.g)}${h(rgb.b)}`;
}

/** Colour between `fg` and `bg` whose contrast against `bg` is as close as possible to `target`. */
export function colourAtContrast(bgHex: string, fgHex: string, target: number): string {
  const bg = parseColor(bgHex)!;
  const fg = parseColor(fgHex)!;
  let best = hex(fg);
  let bestDiff = Infinity;
  for (let t = 0; t <= 1.0001; t += 0.01) {
    const c = { r: bg.r + (fg.r - bg.r) * t, g: bg.g + (fg.g - bg.g) * t, b: bg.b + (fg.b - bg.b) * t };
    const d = Math.abs(contrastRatio(c, bg) - target);
    if (d < bestDiff) {
      bestDiff = d;
      best = hex(c);
    }
  }
  return best;
}

export const DEFECTS: Defect[] = [
  {
    id: "overflow-hero-heading", type: "overflow", kind: "spec", description: "Hero heading is one 64-character unbreakable word", expect: ["QA_OVERFLOW_X", "QA_TEXT_OFFSCREEN"], shouldBlock: true,
    // some hero variants set overflow-wrap:break-word and wrap the token instead of overflowing
    oracle: "document.documentElement.scrollWidth > window.innerWidth + 1 || [...document.querySelectorAll('main h1')].some((h) => h.getBoundingClientRect().right > window.innerWidth + 1 || h.scrollWidth > h.clientWidth + 1)",
    apply: (s) => { const x = clone(s); const h = home(x).sections.find((q: any) => q.type === "hero"); if (!h) return null; h.heading = UNBREAKABLE; return { spec: x, sectionId: h.id }; },
  },
  {
    id: "overflow-section-heading", type: "overflow", kind: "spec", description: "A mid-page section heading is a long URL-like token", expect: ["QA_OVERFLOW_X", "QA_TEXT_OFFSCREEN"], shouldBlock: true,
    // the renderer sets overflow-wrap:break-word on h2, so this normally wraps and never overflows
    oracle: "document.documentElement.scrollWidth > window.innerWidth + 1 || [...document.querySelectorAll('main h2')].some((h) => h.getBoundingClientRect().right > window.innerWidth + 1 || h.scrollWidth > h.clientWidth + 1)",
    apply: (s) => { const x = clone(s); const sec = home(x).sections.filter((q: any) => q.type !== "hero" && "heading" in q && q.heading)[1]; if (!sec) return null; sec.heading = "https://example-store.com/collections/new-arrivals/autumn-winter-2026"; return { spec: x, sectionId: sec.id }; },
  },
  {
    id: "overflow-product-name", type: "overflow", kind: "spec", description: "A product name is a 70-character unbreakable string", expect: ["QA_OVERFLOW_X", "QA_TEXT_OFFSCREEN", "QA_TEXT_CLIPPED"], shouldBlock: false,
    apply: (s) => { const x = clone(s); const g = home(x).sections.find((q: any) => q.type === "product_grid" || q.type === "price_list"); if (!g) return null; if (g.type === "product_grid") g.items[0].name = "Premium_Handwoven_Aso_Oke_Agbada_Set_With_Embroidered_Neckline_XL"; else g.groups[0].items[0].name = "Premium_Handwoven_Aso_Oke_Agbada_Set_With_Embroidered_Neckline_XL"; return { spec: x, sectionId: g.id }; },
  },
  {
    id: "contrast-body-text", type: "contrast", kind: "spec", description: "Body text colour pushed to ~2.2:1 against the page background", expect: ["QA_CONTRAST_LOW"], shouldBlock: true,
    // src/theme/tokens.ts re-derives tone text with readableOn()/ensureContrast(), so this is normally corrected before it reaches the DOM
    oracle: lowContrastOracle("main h1, main h2, main p", 3),
    apply: (s) => { const x = clone(s); x.theme.palette.text = colourAtContrast(x.theme.palette.background, x.theme.palette.text, 2.2); return { spec: x }; },
  },
  {
    id: "contrast-muted-text", type: "contrast", kind: "spec", description: "Muted text colour pushed to ~2.0:1 against the background", expect: ["QA_CONTRAST_LOW", "QA_CONTRAST_AA"], shouldBlock: false,
    // tone muted text is derived from text/background and forced to 4.5:1 (tokens.ts); palette.muted is not used for it
    oracle: lowContrastOracle("main p, main li, main small, main span", 3),
    apply: (s) => { const x = clone(s); x.theme.palette.muted = colourAtContrast(x.theme.palette.background, x.theme.palette.muted, 2.0); return { spec: x }; },
  },
  {
    id: "contrast-surface-tone", type: "contrast", kind: "spec", description: "Surface colour set close to the text colour, then two sections placed on it", expect: ["QA_CONTRAST_LOW", "QA_CONTRAST_AA"], shouldBlock: true,
    apply: (s) => { const x = clone(s); x.theme.palette.surface = colourAtContrast(x.theme.palette.text, x.theme.palette.background, 1.6); const secs = home(x).sections.filter((q: any) => q.type !== "hero").slice(0, 2); if (secs.length < 2) return null; for (const q of secs) q.tone = "surface"; return { spec: x, sectionId: secs[0].id }; },
  },
  {
    id: "alt-filename", type: "alt-text", kind: "spec", description: "An image's alt text is a camera file name", expect: ["QA_IMG_ALT_WEAK"], shouldBlock: false,
    apply: (s) => { const x = clone(s); const t = images(x)[0]; if (!t) return null; t.img.alt = "IMG_20260412_0043.jpg"; return { spec: x, sectionId: t.sectionId }; },
  },
  {
    id: "alt-whitespace", type: "alt-text", kind: "spec", description: "An image's alt text is a single space", expect: ["QA_IMG_ALT_WEAK"], shouldBlock: false,
    apply: (s) => { const x = clone(s); const imgs = images(x); const t = imgs[Math.min(1, imgs.length - 1)]; if (!t) return null; t.img.alt = " "; return { spec: x, sectionId: t.sectionId }; },
  },
  {
    id: "alt-missing-attribute", type: "alt-text", kind: "dom", description: "SYNTHETIC: every <img> loses its alt attribute (renderer bug class)", expect: ["QA_IMG_ALT_MISSING"], shouldBlock: true,
    mutateDom: async (page) => { await page.evaluate("document.querySelectorAll('img').forEach((i) => i.removeAttribute('alt'))"); },
  },
  {
    id: "link-404", type: "links", kind: "spec", description: "Hero button links to a page that does not exist", expect: ["QA_LINK_BROKEN"], shouldBlock: true,
    apply: (s) => { const x = clone(s); const h = home(x).sections.find((q: any) => q.type === "hero" && q.primaryCta); if (!h) return null; h.primaryCta.action = { kind: "link", href: "/this-page-does-not-exist" }; return { spec: x, sectionId: h.id }; },
  },
  {
    id: "link-dangling-anchor", type: "links", kind: "spec", description: "A banner button scrolls to a section id that is not on the page", expect: ["QA_LINK_ANCHOR_MISSING", "QA_LINK_EMPTY"], shouldBlock: true,
    apply: (s) => { const x = clone(s); const b = home(x).sections.find((q: any) => q.type === "cta_banner"); if (!b) return null; b.cta.action = { kind: "anchor", sectionId: "ghost-section" }; return { spec: x, sectionId: b.id }; },
    oracle: "!!document.querySelector('a[href=\"#ghost-section\"]')",
  },
  {
    id: "link-malformed-whatsapp", type: "links", kind: "dom", description: "SYNTHETIC: a wa.me link gets a '+' in the number", expect: ["QA_LINK_MALFORMED"], shouldBlock: true,
    mutateDom: async (page) => { await page.evaluate("(() => { const a = document.querySelector('a[href*=\"wa.me\"]'); if (a) a.setAttribute('href', 'https://wa.me/+234 810 000 0001'); })()"); },
  },
  {
    id: "image-broken", type: "images", kind: "spec", description: "Hero image path does not exist", expect: ["QA_IMG_BROKEN"], shouldBlock: true,
    apply: (s) => { const x = clone(s); const t = images(x)[0]; if (!t) return null; t.img.src = "/assets/gone/missing-hero.png"; return { spec: x, sectionId: t.sectionId }; },
  },
  {
    id: "image-private-address", type: "images", kind: "spec", description: "Image points at a cloud-metadata IP: the worker's egress policy must refuse it (shows as a broken image, never a fetched one)", expect: ["QA_IMG_BROKEN"], shouldBlock: true,
    apply: (s) => { const x = clone(s); const t = images(x)[0]; if (!t) return null; t.img.src = "https://169.254.169.254/latest/meta-data/hero.png"; return { spec: x, sectionId: t.sectionId }; },
  },
  {
    id: "image-huge-original", type: "images", kind: "spec", description: "Hero image is a 2.9 MB camera original", expect: ["QA_IMG_HUGE"], shouldBlock: true,
    apply: (s) => { const x = clone(s); const t = images(x)[0]; if (!t) return null; t.img.src = `${FIXTURE_HOST}/huge.png`; return { spec: x, sectionId: t.sectionId }; },
  },
  {
    id: "image-oversized-thumbnail", type: "images", kind: "spec", description: "Up to four images are 1600px-wide files shown as thumbnails", expect: ["QA_IMG_OVERSIZED"], shouldBlock: false,
    apply: (s) => { const x = clone(s); const imgs = images(x); if (imgs.length < 2) return null; for (const t of imgs.slice(1, 5)) t.img.src = `${FIXTURE_HOST}/large-flat.png`; return { spec: x, sectionId: imgs[1].sectionId }; },
  },
  {
    id: "contrast-pale-text", type: "contrast", kind: "dom", description: "SYNTHETIC: all paragraph text becomes #b5b5b5 (about 2:1 on white)", expect: ["QA_CONTRAST_LOW"], shouldBlock: true,
    oracle: lowContrastOracle("main p", 3), // a dark-themed site already has light text on dark, so #b5b5b5 is fine there
    mutateDom: async (page) => { await page.evaluate("document.querySelectorAll('main p').forEach((p) => { p.style.setProperty('color', '#b5b5b5', 'important'); })"); },
  },
  {
    id: "tap-targets-tiny", type: "tap-target", kind: "dom", description: "SYNTHETIC: six footer/nav links become 16x8px targets packed 8px apart", expect: ["QA_TAP_TARGET_TINY"], shouldBlock: true,
    mutateDom: async (page) => { await page.evaluate("(() => { const links = [...document.querySelectorAll('footer a, header nav a')].filter((a) => a.checkVisibility()).slice(0, 6); links.forEach((a, i) => { a.style.cssText += ';position:fixed;left:8px;top:' + (120 + i * 8) + 'px;width:16px;height:8px;overflow:hidden;padding:0;margin:0;font-size:8px;line-height:1;z-index:5'; }); })()"); },
  },
  {
    id: "text-overlap", type: "layout", kind: "dom", description: "SYNTHETIC: hero subheading is pulled up over the heading", expect: ["QA_TEXT_OVERLAP"], shouldBlock: false,
    mutateDom: async (page) => { await page.evaluate("(() => { const p = document.querySelector('[data-section-type=hero] p:not(.eyebrow)'); if (p) { p.style.position = 'relative'; p.style.top = '-3.4em'; } })()"); },
  },
  {
    id: "layout-shift", type: "layout", kind: "dom", description: "SYNTHETIC: a 320px banner is injected above the content after load", expect: ["QA_CLS_HIGH"], shouldBlock: false,
    mutateDom: async (page) => { await page.evaluate("(() => { const d = document.createElement('div'); d.style.cssText = 'height:320px;background:#ddd'; document.body.prepend(d); })()"); await page.waitForTimeout(300); },
  },
  {
    id: "text-clipped", type: "layout", kind: "dom", description: "SYNTHETIC: the longest section heading's box is cut to 0.6 lines with overflow hidden", expect: ["QA_TEXT_CLIPPED"], shouldBlock: false,
    oracle: "[...document.querySelectorAll('main h2')].some((h) => h.style.overflow === 'hidden' && h.scrollHeight > h.clientHeight + 2)",
    mutateDom: async (page) => { await page.evaluate("(() => { const hs = [...document.querySelectorAll('main h2')].filter((h) => h.checkVisibility()).sort((a, b) => b.textContent.length - a.textContent.length); const h = hs[0]; if (h) { h.style.cssText += ';height:0.6em;overflow:hidden'; } })()"); },
  },
  {
    id: "script-crash", type: "runtime", kind: "dom", description: "SYNTHETIC: an uncaught exception after load", expect: ["QA_PAGE_ERROR"], shouldBlock: true,
    mutateDom: async (page) => { await page.evaluate("setTimeout(() => { throw new Error('seeded crash'); }, 0)"); await page.waitForTimeout(200); },
  },
];

export const defectTypes = [...new Set(DEFECTS.map((d) => d.type))];
