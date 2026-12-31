/**
 * What a secure page takes from the tenant's published site, and nothing else: a name, one colour, one Google Font, a logo and a
 * few links back. Everything is checked against a narrow pattern and returned as plain data; `securePage` escapes it. No tenant
 * HTML or CSS ever reaches a secure page.
 */
import { revalidateTag } from "next/cache";
import type { BoundOffering } from "@/api/schema";
import type { Bundle } from "@/bundle/schema";
import { fontFamiliesIn, googleFontsHref } from "@/bundle/fonts";
import { originOf, type PublishedBundle } from "@/bundle/serve";
import { fetchByHost, fetchByHostFresh, peekSecureHost } from "@/api/client";
import { contrastRatio, parseColor } from "@/qa/color";

export type ShopTheme = {
  name: string;
  color: string;
  onColor: string;
  fontFamily: string | null;
  fontsHref: string | null;
  logoUrl: string | null;
  links: { label: string; href: string }[];
  /** The public site's home page, `<public origin>/`. */
  home: string;
};

export const DEFAULT_COLOR = "#1f2937";
export const COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export const FONT = /^[A-Za-z0-9 ]{1,40}$/;
const LOGO = /^https:\/\/(?:res\.cloudinary\.com|images\.unsplash\.com|cdn\.pixabay\.com)\/[A-Za-z0-9_\-./%~:@,+=?&]{1,400}$/;
const MAX_LINKS = 6;
const MAX_LABEL = 40;

// The header is up to 40 KB of tenant html. No pattern below may look past the next `<`, so each one reads it once.
const IMG = /<img(?=[\s/>])([^<>]*)>/i;
const ANCHOR = /<a(?=[\s/>])([^<>]*)>([^<]*(?:<(?!\/?a[\s/>])[^<]*)*)<\/a\s*>/gi;
const ATTR = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function withoutComments(html: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = html.indexOf("<!--", at);
    if (open < 0) return out + html.slice(at);
    out += html.slice(at, open);
    const close = html.indexOf("-->", open + 4);
    if (close < 0) return out;
    at = close + 3;
  }
}

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "\u2019", lsquo: "\u2018", rdquo: "\u201d", ldquo: "\u201c",
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", middot: "\u00b7", bull: "\u2022", copy: "\u00a9", reg: "\u00ae", trade: "\u2122",
};
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, e: string) => {
    if (e[0] !== "#") return Object.hasOwn(NAMED, e) ? NAMED[e] : whole;
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n <= 0x10ffff ? String.fromCodePoint(n) : whole;
  });

/** One line of plain text, at most `max` code points. */
const plain = (s: string, max: number) => Array.from(s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim()).slice(0, max).join("").trim();

function attr(attrs: string, name: string): string | null {
  for (const m of attrs.matchAll(ATTR)) if (m[1].toLowerCase() === name) return decode(m[2] ?? m[3] ?? m[4] ?? "");
  return null;
}

/** A same-site path (`/shop`, `/#order`) as a URL on the public origin; anything else is dropped. */
function publicLink(href: string, origin: string): string | null {
  // Whitespace and control characters are removed by browsers before parsing, and `\` reads as `/`: both can turn a path into a host.
  if (href.length > 200 || !href.startsWith("/") || href.startsWith("//") || /[\\\s\u0000-\u001f\u007f]/.test(href)) return null;
  const url = new URL(href, origin);
  return url.origin === new URL(origin).origin ? url.href : null;
}

function linksOf(header: string, origin: string): ShopTheme["links"] {
  const out: ShopTheme["links"] = [];
  for (const m of header.matchAll(ANCHOR)) {
    const href = publicLink(attr(m[1], "href") ?? "", origin);
    const label = plain(decode(m[2].replace(/<[^<>]*>/g, " ")), MAX_LABEL);
    // The shop's name and logo already lead home.
    if (!href || !label || href === `${origin}/` || out.some((l) => l.href === href && l.label === label)) continue;
    out.push({ label, href });
    if (out.length === MAX_LINKS) break;
  }
  return out;
}

/** The header's first image. In an image slot, its source comes from the bundle's slot and never from the markup (as on the site). */
function logoOf(header: string, assets: Bundle["assets"]): string | null {
  const img = IMG.exec(header);
  if (!img) return null;
  const slotName = attr(img[1], "data-slot");
  let url: string | null;
  if (slotName === null) url = attr(img[1], "src");
  else {
    const source = assets.find((a) => a.slot === slotName)?.source;
    url = source && (source.kind === "upload" || source.kind === "generated") ? source.ref : null;
  }
  return url && LOGO.test(url) ? url : null;
}

function onColorFor(color: string): string {
  const bg = parseColor(color)!;
  const white = contrastRatio(bg, { r: 255, g: 255, b: 255 });
  const dark = contrastRatio(bg, { r: 17, g: 17, b: 17 });
  return white >= dark ? "#ffffff" : "#111111";
}

export function defaultTheme(publicOrigin: string): ShopTheme {
  return { name: "Shop", color: DEFAULT_COLOR, onColor: "#ffffff", fontFamily: null, fontsHref: null, logoUrl: null, links: [], home: `${publicOrigin}/` };
}

/** Pure. `publicOrigin` is `https://<public host>`, no trailing slash. */
export function shopTheme(bundle: Bundle, publicOrigin: string): ShopTheme {
  const header = withoutComments(bundle.layout.header?.html ?? "");
  const color = bundle.meta.themeColor && COLOR.test(bundle.meta.themeColor) ? bundle.meta.themeColor : DEFAULT_COLOR;
  // Only names on the renderer's own Google Fonts allow-list come out of `fontFamiliesIn`: the first the site's css uses.
  const family = fontFamiliesIn(bundle.css).find((f) => FONT.test(f)) ?? null;
  return {
    name: plain(bundle.meta.title.split("|")[0], 70) || "Shop",
    color,
    onColor: onColorFor(color),
    fontFamily: family,
    fontsHref: family ? googleFontsHref(`font-family:"${family}"`) : null,
    logoUrl: logoOf(header, bundle.assets),
    links: linksOf(header, publicOrigin),
    home: `${publicOrigin}/`,
  };
}

export type SecureShop = {
  siteId: string;
  publicHost: string;
  state: "published" | "offline";
  theme: ShopTheme;
  /** The published bundle of the public host (catalogue data in `bundle.bound`); null when offline or not a bundle site. */
  bundle: PublishedBundle | null;
};

/**
 * The catalogue as the API has it now, for when it says a price this renderer showed is no longer current: the site's cached
 * copy is dropped first, so the next request reads it again too. null when there is no newer copy to be had.
 */
export async function freshOfferings(site: Pick<SecureShop, "siteId" | "publicHost">, drop: (publicHost: string) => void = dropCachedSite): Promise<BoundOffering[] | null> {
  try {
    drop(site.publicHost);
  } catch {
    console.error("checkout: could not drop the cached catalogue"); // the 60 s safety TTL still ends it
  }
  try {
    const found = await fetchByHostFresh(site.publicHost);
    return found.kind === "published_bundle" && found.siteId === site.siteId ? found.bound.offerings : null;
  } catch {
    return null;
  }
}

const dropCachedSite = (publicHost: string) => revalidateTag(`host:${publicHost}`, { expire: 0 });

/** The shop a secure host belongs to, or null when the host is no site's secure address. Throws UpstreamError when the API cannot say. */
export async function loadSecureShop(secureHost: string): Promise<SecureShop | null> {
  const site = await peekSecureHost(secureHost);
  if (site.kind === "not_found") return null;
  const { siteId, publicHost, state } = site;
  const origin = originOf({ primaryHost: publicHost, host: publicHost });
  const found = state === "published" ? await fetchByHost(publicHost) : null;
  // The same site, or nothing of it: an address that moved between the two calls must not lend one shop's look to another.
  const bundle = found?.kind === "published_bundle" && found.siteId === siteId ? found : null;
  return { siteId, publicHost, state, theme: bundle ? shopTheme(bundle.bundle, origin) : defaultTheme(origin), bundle };
}
