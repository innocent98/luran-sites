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
  poweredBy: boolean;
  /** Editor preview: noindex and the selection bridge. Never true for a published page. */
  preview: boolean;
  /** Load the chat widget (`/_luran/widget.js` + `/_luran/widget-init.js`) on pages that place `<luran-chat>`: the site has widget credentials and the chat origin is configured. Never in a preview. */
  widget?: boolean;
  /** offering id -> https image URL, used by `source.kind = "offering"` slots. */
  offeringImages?: Record<string, string>;
};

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

const CLOUDINARY = /^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_\-./%~:@,+=]{1,400}$/;

function slotSrc(slot: Slot | undefined, ctx: AssembleCtx): string {
  if (!slot) return NEUTRAL_IMAGE;
  const s = slot.source;
  if (s.kind === "none") return NEUTRAL_IMAGE;
  const url = s.kind === "offering" ? (ctx.offeringImages?.[s.ref] ?? "") : s.ref;
  return CLOUDINARY.test(url) ? url : NEUTRAL_IMAGE;
}

const ATTR = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const quote = (v: string) => `"${v.replace(/"/g, "&quot;")}"`;

/** Fills every `<img data-slot>`: src always comes from the bundle's slot, never from the markup. */
function fillSlots(html: string, slots: Map<string, Slot>, ctx: AssembleCtx): string {
  return html.replace(/<img\b([^>]*)>/gi, (whole, attrs: string) => {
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
    const out = kept.map(([k, v]) => (v === null ? k : `${k}=${quote(v)}`));
    out.push(`src=${quote(slotSrc(slot, ctx))}`);
    if (!has("alt")) out.push(`alt=${quote(esc(slot?.alt ?? ""))}`);
    if (!has("loading")) out.push('loading="lazy"');
    if (!has("decoding")) out.push('decoding="async"');
    return `<img ${out.join(" ")}>`;
  });
}

// ---------------------------------------------------------------- document
const wrap = (tag: "section" | "header" | "footer", s: Section, slots: Map<string, Slot>, ctx: AssembleCtx) =>
  `<${tag} id="${s.id}" data-luran-section="${s.id}">${fillSlots(s.html, slots, ctx)}</${tag}>`;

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
  ];
  const scripts = [
    ...(ctx.widget && !ctx.preview && placesChat(s.body) ? [`<script src="/_luran/widget.js" defer></script>`, `<script src="/_luran/widget-init.js" defer></script>`] : []),
    ...(b.js.length ? [`<script src="/_luran/site.${jsHash}.js" defer></script>`] : []),
    ...(ctx.partsHash ? [`<script src="/_luran/parts.${ctx.partsHash}.js" defer></script>`] : []),
    ...(ctx.preview ? [`<script src="/_luran/preview-bridge.js" defer></script>`] : []),
  ];
  const badge = ctx.poweredBy ? `<p style="margin:0;padding:12px;text-align:center;font:13px/1.4 system-ui,sans-serif;background:#fff;color:#444">Powered by Luran</p>` : "";
  return `<!doctype html>\n<html lang="${esc(b.meta.lang)}">\n<head>\n${head.join("\n")}\n</head>\n<body>\n${s.body}\n${badge}${scripts.join("\n")}\n</body>\n</html>\n`;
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
