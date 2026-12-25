/**
 * Bundle -> HTML document (plan S2 T2). Pure string assembly, no React: the page must carry no inline script, so it
 * cannot be a Next page (Next streams its flight data as inline scripts). The route handlers in src/app/lsb call this.
 *
 *   <head>  title, description, canonical, Open Graph, one Google Fonts <link>, /_luran/site.<hash>.css
 *   <body>  layout header | <main> one <section id data-luran-section> per section | layout footer
 *           /_luran/site.<hash>.js and /_luran/parts.<hash>.js, both `defer`, both same-origin files
 *
 * Every dynamic value that is not section html goes through esc(). Section html is trusted only as far as the
 * backend scan and the CSP trust it (docs/sop/bundle-renderer.md).
 */
import { createHash } from "node:crypto";
import { googleFontsHref } from "./fonts";
import type { Bundle, Page, Section, Slot } from "./schema";

export type AssembleCtx = {
  /** `https://<primary host>` with no trailing slash: canonical and og:url. */
  origin: string;
  /** Pinned parts runtime (`parts.<hash>.js`); null serves no parts script at all. */
  partsHash: string | null;
  /** Editor preview: noindex and the selection bridge. Never true for a published page. */
  preview: boolean;
  /** Load the chat widget (`/_luran/widget.js` + `/_luran/widget-init.js`) on pages that place `<luran-chat>`: the site has widget credentials and the chat origin is configured. Never in a preview. */
  widget?: boolean;
  /** offering id -> https image URL, used by `source.kind = "offering"` slots. */
  offeringImages?: Record<string, string>;
  /** Stock photos on the site and who took them (the by-host `photoCredits`). Each Unsplash photo carries its own small credit label (`creditLabel`); there is no page-wide credit line. */
  photoCredits?: PhotoCredit[];
};

/** One photographer credit, as the API sends it. Links are https on the provider's own site only (see `parsePhotoCredits`). */
export type PhotoCredit = { provider: "unsplash" | "pixabay"; photographer: string; photographerUrl: string; pageUrl: string; slots: string[] };

const CREDIT_URL = { unsplash: /^https:\/\/unsplash\.com\/[A-Za-z0-9_\-./%~:@,+=?&]{0,300}$/, pixabay: /^https:\/\/pixabay\.com\/[A-Za-z0-9_\-./%~:@,+=?&]{0,300}$/ } as const;

/** Keeps only well-formed credits: a known provider, a plain name, and links on that provider's own site. Anything else is dropped (a page never fails for a credit). */
export function parsePhotoCredits(raw: unknown): PhotoCredit[] {
  if (!Array.isArray(raw)) return [];
  const out: PhotoCredit[] = [];
  for (const r of raw.slice(0, 50)) {
    if (!r || typeof r !== "object") continue;
    const c = r as Record<string, unknown>;
    const provider = c.provider === "unsplash" || c.provider === "pixabay" ? c.provider : null;
    if (!provider || typeof c.photographer !== "string" || !c.photographer.trim() || c.photographer.length > 120) continue;
    const link = (v: unknown) => (typeof v === "string" && CREDIT_URL[provider].test(v) ? v : "");
    const slots = Array.isArray(c.slots) ? c.slots.filter((x): x is string => typeof x === "string").slice(0, 100) : [];
    out.push({ provider, photographer: c.photographer.trim(), photographerUrl: link(c.photographerUrl), pageUrl: link(c.pageUrl), slots });
  }
  return out;
}

export type AssembledDoc = { html: string; cssHash: string; jsHash: string };

export const hashText = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const SEGMENT = /^[a-z0-9-]+$/;
/** Request path segments -> a bundle page path, or null when it cannot be one. A trailing slash is the same page. */
export function normalizePagePath(segments: string[]): string | null {
  const segs = segments.slice();
  if (segs.length && segs[segs.length - 1] === "") segs.pop();
  if (segs.length > 2) return null;
  for (const s of segs) if (!SEGMENT.test(s)) return null;
  return "/" + segs.join("/");
}

export const findPage = (b: Bundle, path: string): Page | undefined => b.pages.find((p) => p.path === path);

// ---------------------------------------------------------------- image slots
const NEUTRAL_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" preserveAspectRatio="xMidYMid slice"><defs><pattern id="p" width="24" height="24" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="24" height="24" fill="#e9e6df"/><rect width="12" height="24" fill="#e1ddd4"/></pattern></defs><rect width="800" height="600" fill="url(#p)"/></svg>';
export const NEUTRAL_IMAGE = `data:image/svg+xml,${encodeURIComponent(NEUTRAL_SVG)}`;

/**
 * Designed fallback art for a slot that has no picture (none made yet, the plan has no pictures, or the allowance is spent).
 * It replaces the old striped "no photo" pattern: a soft three-colour gradient with a few large translucent shapes, a different
 * palette and composition per slot name, so a page of empty slots still looks intentional. Deterministic (same slot, same art),
 * no external references, and still a `data:image/svg+xml` URI, so the QA gate keeps reporting the slot as unfilled (a warning, never a block).
 * The SVG slices (`preserveAspectRatio="xMidYMid slice"`) to fill a box of any shape.
 */
const ART_PALETTES: readonly [string, string, string][] = [
  ["#f6e9da", "#e9b896", "#c4714b"], // clay
  ["#e8f0e6", "#b7d2b3", "#6c9b80"], // sage
  ["#e3eff6", "#9fc8df", "#3f7ea6"], // lagoon
  ["#f0e5f2", "#cbaad9", "#6d5ba8"], // dusk
  ["#fdeed6", "#f6b97c", "#de6149"], // sunrise
  ["#e9ecf1", "#b4bdcc", "#5b6984"], // slate
  ["#fbe8ea", "#efb5bf", "#c2607a"], // rose
  ["#e5eee8", "#88b19c", "#2d6a56"], // forest
];

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function fallbackArt(seed: string): string {
  const h = hashSeed(seed || "slot");
  const [c1, c2, c3] = ART_PALETTES[h % ART_PALETTES.length];
  const f = (shift: number, mod: number) => ((h >>> shift) % mod) / mod; // 0..1 from the hash
  const x1 = Math.round(150 + f(3, 100) * 350), y1 = Math.round(120 + f(7, 100) * 250);
  const x2 = Math.round(650 + f(11, 100) * 400), y2 = Math.round(380 + f(15, 100) * 280);
  const r1 = Math.round(380 + f(19, 100) * 220), r2 = Math.round(330 + f(23, 100) * 240);
  const angle = Math.round(20 + f(5, 100) * 60);
  const ring = Math.round(220 + f(13, 100) * 200);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" preserveAspectRatio="xMidYMid slice">' +
    `<defs><linearGradient id="g" gradientTransform="rotate(${angle} .5 .5)"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>` +
    `<radialGradient id="a"><stop offset="0" stop-color="${c3}" stop-opacity=".55"/><stop offset="1" stop-color="${c3}" stop-opacity="0"/></radialGradient>` +
    `<radialGradient id="b"><stop offset="0" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>` +
    '<rect width="1200" height="800" fill="url(#g)"/>' +
    `<circle cx="${x1}" cy="${y1}" r="${r1}" fill="url(#b)"/>` +
    `<circle cx="${x2}" cy="${y2}" r="${r2}" fill="url(#a)"/>` +
    `<circle cx="${x2}" cy="${y2}" r="${ring}" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="2"/>` +
    `<circle cx="${x2}" cy="${y2}" r="${Math.round(ring * 1.45)}" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="2"/>` +
    "</svg>";
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const CLOUDINARY = /^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_\-./%~:@,+=]{1,400}$/;
/** A hotlinked Unsplash photo (its API rules require hotlinking): `images.unsplash.com/<photo>?ixid=...&w=...`. Only that host, only plain query characters, and at most the 200 characters a slot ref holds. */
const UNSPLASH = /^https:\/\/images\.unsplash\.com\/[A-Za-z0-9_\-.%~]{1,100}\?[A-Za-z0-9_\-.%~:@,+=&]{1,150}$/;
const imageUrlOk = (url: string) => url.length <= 400 && (CLOUDINARY.test(url) || UNSPLASH.test(url));

function slotSrc(slot: Slot | undefined, ctx: AssembleCtx, name: string): string {
  if (!slot) return fallbackArt(name);
  const s = slot.source;
  if (s.kind === "none") return fallbackArt(name);
  const url = s.kind === "offering" ? (ctx.offeringImages?.[s.ref] ?? "") : s.ref;
  return imageUrlOk(url) ? url : fallbackArt(name);
}

const ATTR = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const quote = (v: string) => `"${v.replace(/"/g, "&quot;")}"`;

/** Unsplash credits by slot name. Only Unsplash asks for a visible credit (Pixabay needs none); a slot with no entry gets no label. Cached per credit list. */
const CREDIT_MAPS = new WeakMap<PhotoCredit[], Map<string, PhotoCredit>>();
function unsplashCredits(ctx: AssembleCtx): Map<string, PhotoCredit> {
  const list = ctx.photoCredits;
  if (!list?.length) return new Map();
  let m = CREDIT_MAPS.get(list);
  if (!m) {
    m = new Map();
    for (const c of list) if (c.provider === "unsplash") for (const slot of c.slots) if (!m.has(slot)) m.set(slot, c);
    CREDIT_MAPS.set(list, m);
  }
  return m;
}

const UNSPLASH_HOME = "https://unsplash.com/?utm_source=luran&utm_medium=referral";
/**
 * The credit for one Unsplash picture, drawn ON the picture: "Photo by <photographer> on Unsplash", both linked (the photographer's profile and
 * Unsplash, with the utm parameters the backend put on the profile link and the one above). It is an absolutely positioned sibling of the `<img>`,
 * pinned to the image's bottom-right corner by CSS anchor positioning (`anchor` names the image), so it takes no room in any layout. `CREDIT_CSS`
 * shows it on hover, keyboard focus or a tap. Inline styles only for what is per picture; the bundle's own CSS is not ours to extend.
 */
function creditLabel(c: PhotoCredit, anchor: string): string {
  const link = (href: string, text: string) => (href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text));
  return `<span data-luran-credit style="position-anchor:${anchor}">Photo by ${link(c.photographerUrl, c.photographer)} on ${link(UNSPLASH_HOME, "Unsplash")}</span>`;
}

/**
 * The stylesheet for the credit labels, put in the head only on a page that has one. The label is invisible (not display:none, so keyboards and
 * screen readers still reach it) until the pointer is over its container, a link inside it has focus, or the picture was tapped (touch keeps `:hover`).
 * A browser without CSS anchor positioning drops the `anchor()` declarations and the label stays where it falls in the flow, out of the layout, still hover-only.
 */
export const CREDIT_CSS =
  "[data-luran-credit]{position:absolute;right:anchor(right);bottom:anchor(bottom);max-width:calc(anchor-size(width) - 12px);margin:0 6px 6px 0;z-index:10;box-sizing:border-box;padding:2px 6px;border-radius:4px;background:rgba(0,0,0,.62);color:#fff;font:11px/1.4 system-ui,sans-serif;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:0;pointer-events:none;transition:opacity .15s}" +
  "[data-luran-credit] a{color:inherit;text-decoration:underline}" +
  "[data-luran-credit] a:focus-visible{outline:2px solid #fff;outline-offset:-2px}" +
  ":hover>[data-luran-credit],[data-luran-credit]:hover,[data-luran-credit]:focus-within{opacity:1;pointer-events:auto}" +
  "@media (prefers-reduced-motion:reduce){[data-luran-credit]{transition:none}}";

/** Opening and closing tags a credit label must not sit inside (a link inside a link or a button is invalid HTML and the parser would tear it apart). */
const IMG_OR_WRAPPER = /<img\b[^>]*>|<(\/?)(a|button|picture)(?=[\s>/])[^>]*>/gi;

/**
 * Fills every `<img data-slot>`: src always comes from the bundle's slot, never from the markup. A picture that is a hotlinked Unsplash photo with a
 * known credit also gets its own credit label right after it (after the closing tag when the image is inside a link, button or picture).
 * `scope` (the section id) makes the anchor names unique across the page.
 */
function fillSlots(html: string, slots: Map<string, Slot>, ctx: AssembleCtx, scope: string): string {
  const credits = unsplashCredits(ctx);
  let depth = 0; // open <a>/<button>/<picture> around the current position
  let pending = ""; // labels waiting for the end of that wrapper
  let n = 0;
  const out = html.replace(IMG_OR_WRAPPER, (whole, closing?: string, wrapper?: string) => {
    if (wrapper) {
      if (closing) {
        if (depth > 0 && --depth === 0 && pending) {
          const labels = pending;
          pending = "";
          return whole + labels;
        }
        return whole;
      }
      if (!/\/\s*>$/.test(whole)) depth++;
      return whole;
    }
    const attrs = whole.slice(4, -1);
    const kept: [string, string | null][] = [];
    let slotName: string | null = null;
    for (const m of attrs.replace(/\/\s*$/, "").matchAll(ATTR)) {
      const name = m[1].toLowerCase();
      const value = m[2] ?? m[3] ?? m[4] ?? null;
      if (name === "data-slot") slotName = value;
      if (name === "src" || name === "srcset" || name === "sizes") continue;
      kept.push([m[1], value]);
    }
    if (slotName === null) return whole;
    const slot = slots.get(slotName);
    const has = (n: string) => kept.some(([k]) => k.toLowerCase() === n);
    const src = slotSrc(slot, ctx, slotName);
    const credit = credits.get(slotName);
    const label = credit && /^https:\/\/images\.unsplash\.com\//.test(src) ? credit : null; // an upload, an AI picture or fallback art in that slot shows no credit
    const anchor = `--lp-${scope}-${n++}`;
    const parts = kept
      .filter(([k]) => !(label && k.toLowerCase() === "style"))
      .map(([k, v]) => (v === null ? k : `${k}=${quote(v)}`));
    if (label) {
      const own = kept.find(([k]) => k.toLowerCase() === "style")?.[1]?.replace(/[;\s]*$/, "");
      parts.push(`style=${quote(`${own ? `${own};` : ""}anchor-name:${anchor}`)}`);
    }
    parts.push(`src=${quote(src)}`);
    if (!has("alt")) parts.push(`alt=${quote(esc(slot?.alt ?? ""))}`);
    if (!has("loading")) parts.push('loading="lazy"');
    if (!has("decoding")) parts.push('decoding="async"');
    const img = `<img ${parts.join(" ")}>`;
    if (!label) return img;
    if (depth > 0) {
      pending += creditLabel(label, anchor);
      return img;
    }
    return img + creditLabel(label, anchor);
  });
  return out + pending;
}

// ---------------------------------------------------------------- document
const wrap = (tag: "section" | "header" | "footer", s: Section, slots: Map<string, Slot>, ctx: AssembleCtx) =>
  `<${tag} id="${s.id}" data-luran-section="${s.id}">${fillSlots(s.html, slots, ctx, s.id)}</${tag}>`;

type Shell = { title: string; description: string; path: string; noindex: boolean; body: string };

/** Does this page place `<luran-chat>` (in a section, the header or the footer)? The widget loads only where the page asks for it. */
const placesChat = (body: string): boolean => /<luran-chat[\s>/]/i.test(body);

function shell(b: Bundle, cssHash: string, jsHash: string, ctx: AssembleCtx, s: Shell): string {
  const url = `${ctx.origin}${s.path}`;
  const fonts = googleFontsHref(b.css);
  const noindex = s.noindex || ctx.preview;
  const head = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${esc(s.title)}</title>`,
    `<meta name="description" content="${esc(s.description)}">`,
    ...(noindex ? [`<meta name="robots" content="noindex, nofollow">`] : [`<link rel="canonical" href="${esc(url)}">`]),
    ...(b.meta.themeColor ? [`<meta name="theme-color" content="${esc(b.meta.themeColor)}">`] : []),
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${esc(b.meta.title)}">`,
    `<meta property="og:title" content="${esc(s.title)}">`,
    `<meta property="og:description" content="${esc(s.description)}">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta name="twitter:card" content="summary">`,
    ...(fonts ? [`<link rel="preconnect" href="https://fonts.googleapis.com">`, `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`, `<link rel="stylesheet" href="${esc(fonts)}">`] : []),
    `<link rel="stylesheet" href="/_luran/site.${cssHash}.css">`,
    ...(s.body.includes("data-luran-credit") ? [`<style data-luran-credit-css>${CREDIT_CSS}</style>`] : []),
  ];
  const scripts = [
    ...(ctx.widget && !ctx.preview && placesChat(s.body) ? [`<script src="/_luran/widget.js" defer></script>`, `<script src="/_luran/widget-init.js" defer></script>`] : []),
    ...(b.js.length ? [`<script src="/_luran/site.${jsHash}.js" defer></script>`] : []),
    ...(ctx.partsHash ? [`<script src="/_luran/parts.${ctx.partsHash}.js" defer></script>`] : []),
    ...(ctx.preview ? [`<script src="/_luran/preview-bridge.js" defer></script>`] : []),
  ];
  return `<!doctype html>\n<html lang="${esc(b.meta.lang)}">\n<head>\n${head.join("\n")}\n</head>\n<body>\n${s.body}\n${scripts.join("\n")}\n</body>\n</html>\n`;
}

function bodyOf(b: Bundle, sections: string, ctx: AssembleCtx): string {
  const slots = new Map(b.assets.map((a) => [a.slot, a]));
  return [b.layout.header ? wrap("header", b.layout.header, slots, ctx) : "", `<main>${sections}</main>`, b.layout.footer ? wrap("footer", b.layout.footer, slots, ctx) : ""].filter(Boolean).join("\n");
}

/** The page at `pagePath`, or null when the bundle has no such page (the caller answers 404, never the home page). */
export function assembleDocument(b: Bundle, pagePath: string, ctx: AssembleCtx): AssembledDoc | null {
  const page = findPage(b, pagePath);
  if (!page) return null;
  const slots = new Map(b.assets.map((a) => [a.slot, a]));
  const cssHash = hashText(b.css);
  const jsHash = hashText(b.js);
  const sections = page.sections.map((s) => wrap("section", s, slots, ctx)).join("\n");
  const html = shell(b, cssHash, jsHash, ctx, { title: page.title, description: page.description || b.meta.description, path: page.path, noindex: false, body: bodyOf(b, sections, ctx) });
  return { html, cssHash, jsHash };
}

/** A themed 404 for an unknown path: the site's own header, footer and css around a short message. */
export function assembleNotFound(b: Bundle, ctx: AssembleCtx): AssembledDoc {
  const cssHash = hashText(b.css);
  const jsHash = hashText(b.js);
  const msg = `<section id="not-found" data-luran-section="not-found"><div class="wrap" style="padding:72px 24px;text-align:center"><h1>Page not found</h1><p>That page does not exist. <a href="/">Go to the home page</a>.</p></div></section>`;
  const html = shell(b, cssHash, jsHash, ctx, { title: `Page not found | ${b.meta.title}`, description: b.meta.description, path: "/", noindex: true, body: bodyOf(b, msg, ctx) });
  return { html, cssHash, jsHash };
}

/**
 * The page Paystack sends the buyer back to (`/_luran/checkout/return?reference=...`): the site's own header, footer and css around the
 * `<luran-checkout-return>` element, which asks for the order and draws its state. The order is never in this HTML (the reference is in
 * the URL, and only the browser's script reads it). `ctx.partsHash` is the CURRENT runtime, not the version's pinned one: only a runtime
 * built with this element can draw the page. noindex, and no canonical link.
 */
export function assembleCheckoutReturn(b: Bundle, ctx: AssembleCtx): AssembledDoc {
  const cssHash = hashText(b.css);
  const jsHash = hashText(b.js);
  const inner = `<section id="checkout-return" data-luran-section="checkout-return"><div class="wrap" style="max-width:40rem;margin:0 auto;padding:48px 24px"><h1>Your order</h1><luran-checkout-return>Checking your order\u2026</luran-checkout-return><noscript><p>This page needs JavaScript to show your order. If you were charged, the shop will see your payment.</p></noscript></div></section>`;
  const html = shell(b, cssHash, jsHash, ctx, { title: `Your order | ${b.meta.title}`, description: b.meta.description, path: "/_luran/checkout/return", noindex: true, body: bodyOf(b, inner, ctx) });
  return { html, cssHash, jsHash };
}
