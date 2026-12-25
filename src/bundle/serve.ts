/**
 * The three things a bundle site answers, as plain `Response` builders (the route handlers in src/app/lsb are thin):
 *   documentResponse  /<page>                         HTML, 200 or a themed 404
 *   assetResponse     /_luran/site.<hash>.css|js      the version's own css and js, content-addressed
 *   dataResponse      /_luran/data/<kind>             live tenant data for the parts runtime (no keys, no PII)
 */
import { bundleHeaders, bundlePreviewHeaders, checkoutReturnHeaders } from "@/api/security-headers";
import type { Resolved } from "@/api/client";
import { widgetEnabled } from "./widget";
import { assembleCheckoutReturn, assembleDocument, assembleNotFound, normalizePagePath, hashText, parsePhotoCredits, type AssembleCtx } from "./assemble";

export type PublishedBundle = Extract<Resolved, { kind: "published_bundle" }>;

const CLOUDINARY = /^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_\-./%~:@,+=]{1,400}$/;

/** `https://<primary host>`; http only on the local harness, like the spec renderer (src/app/seo.ts). */
export function originOf(site: Pick<PublishedBundle, "primaryHost" | "host">): string {
  const scheme = process.env.NODE_ENV === "production" && process.env.SITES_INSECURE_ORIGIN !== "1" ? "https" : "http";
  return `${scheme}://${site.primaryHost || site.host}`;
}

/** The pinned runtime of a version; an unpinned version (a draft) runs the current one. */
export type PartsPolicy = { current: string | null };

function ctxFor(site: PublishedBundle, preview: boolean, parts: PartsPolicy): AssembleCtx {
  const offeringImages: Record<string, string> = {};
  for (const o of site.bound.offerings) if (o.imageUrl && CLOUDINARY.test(o.imageUrl)) offeringImages[o.id] = o.imageUrl;
  return { origin: originOf(site), partsHash: site.partsHash ?? parts.current, preview, offeringImages, photoCredits: parsePhotoCredits(site.photoCredits), widget: !preview && widgetEnabled(site) };
}

// ---------------------------------------------------------------- remembered assets
// The page that was just served names its css and js by hash. A visitor who loaded it a moment before a publish still
// asks for the OLD hash, and a preview asks for a draft that is not published, so the last documents assembled keep their
// two files here. Keyed by host AND file name: a hash is only 48 bits, and one tenant must never be able to supply
// another's file. Bounded by bytes; per process (a miss is a 404 and a reload).
const MAX_BYTES = 48 * 1024 * 1024;
type Remembered = { type: string; body: string };
const g = globalThis as unknown as { __lsAssets?: { map: Map<string, Remembered>; bytes: number } };
const store = () => (g.__lsAssets ??= { map: new Map(), bytes: 0 });

/** `preview` files are a draft: they live under their own key, and only the cookie-gated preview route may read them. */
export function rememberAsset(host: string, file: string, type: string, body: string, preview = false) {
  const s = store();
  const key = `${preview ? "preview:" : ""}${host}/${file}`;
  const old = s.map.get(key);
  if (old) {
    s.bytes -= old.body.length;
    s.map.delete(key);
  }
  s.map.set(key, { type, body });
  s.bytes += body.length;
  while (s.bytes > MAX_BYTES && s.map.size > 1) {
    const k = s.map.keys().next().value!;
    s.bytes -= s.map.get(k)!.body.length;
    s.map.delete(k);
  }
}
export const clearAssets = () => {
  store().map.clear();
  store().bytes = 0;
};

const TYPES = { css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8" } as const;

// ---------------------------------------------------------------- documents
function docHeaders(preview: boolean): Record<string, string> {
  const base = preview ? bundlePreviewHeaders() : bundleHeaders();
  return { ...base, "content-type": "text/html; charset=utf-8", ...(preview ? {} : { "cache-control": "public, s-maxage=60, stale-while-revalidate=300" }) };
}

export function documentResponse(site: PublishedBundle, segments: string[], opts: { preview: boolean; parts: PartsPolicy; host: string }): Response {
  const ctx = ctxFor(site, opts.preview, opts.parts);
  const headers = docHeaders(opts.preview);
  const path = normalizePagePath(segments);
  const doc = path === null ? null : assembleDocument(site.bundle, path, ctx);
  const done = doc ?? assembleNotFound(site.bundle, ctx);
  rememberAsset(opts.host, `site.${done.cssHash}.css`, TYPES.css, site.bundle.css, opts.preview);
  if (site.bundle.js.length) rememberAsset(opts.host, `site.${done.jsHash}.js`, TYPES.js, site.bundle.js, opts.preview);
  return new Response(done.html, { status: doc ? 200 : 404, headers });
}

/** The checkout return page: the site's theme around the return element, under the bundle CSP, never cached, and with no Referer sent on. */
export function checkoutReturnResponse(site: PublishedBundle, opts: { parts: PartsPolicy; host: string }): Response {
  // The current runtime, not the version's pinned one (an older runtime has no return element); no chat widget on this page.
  const ctx: AssembleCtx = { ...ctxFor(site, false, opts.parts), partsHash: opts.parts.current, widget: false };
  const done = assembleCheckoutReturn(site.bundle, ctx);
  rememberAsset(opts.host, `site.${done.cssHash}.css`, TYPES.css, site.bundle.css);
  if (site.bundle.js.length) rememberAsset(opts.host, `site.${done.jsHash}.js`, TYPES.js, site.bundle.js);
  return new Response(done.html, { status: 200, headers: { ...checkoutReturnHeaders(), "content-type": "text/html; charset=utf-8" } });
}

// ---------------------------------------------------------------- assets
const ASSET = /^site\.([0-9a-f]{12})\.(css|js)$/;

/**
 * `site` is null when the host has no published bundle (a preview before the first publish): only remembered files can answer.
 * `preview`: the request carried a verified preview cookie (the proxy sends those to /lsb/passet). Only then may a draft's remembered
 * file answer, and the answer is never cacheable by anyone else. Without it, only the published version's files and the files of
 * documents that were once published answer, with the immutable public cache.
 */
export function assetResponse(site: PublishedBundle | null, file: string, host: string, preview = false): Response {
  const m = ASSET.exec(file);
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
  if (!m) return notFound();
  const [, hash, ext] = m;
  const current = site ? (ext === "css" ? site.bundle.css : site.bundle.js) : "";
  let body: string | null = site && hash === hashText(current) && (ext === "css" || current.length > 0) ? current : null;
  let draft = false;
  if (body === null && preview) {
    body = store().map.get(`preview:${host}/${file}`)?.body ?? null;
    draft = body !== null;
  }
  if (body === null) body = store().map.get(`${host}/${file}`)?.body ?? null;
  if (body === null) return notFound();
  return new Response(body, { status: 200, headers: { "content-type": TYPES[ext as "css" | "js"], "cache-control": draft || preview ? "private, no-store" : "public, max-age=31536000, immutable", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" } });
}

// ---------------------------------------------------------------- data for the parts
export const DATA_KINDS = ["products", "reviews", "hours", "contact"] as const;
export type DataKind = (typeof DATA_KINDS)[number];

const clampInt = (raw: string | null, lo: number, hi: number, dflt: number) => {
  const n = raw !== null && /^\d{1,4}$/.test(raw) ? Number(raw) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

export function dataResponse(site: PublishedBundle, kind: string, params: URLSearchParams): Response {
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=30, s-maxage=60", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: status === 200 ? headers : { ...headers, "cache-control": "no-store" } });
  const b = site.bound;
  switch (kind) {
    case "products": {
      const category = (params.get("category") ?? "").slice(0, 60).toLowerCase();
      const limit = clampInt(params.get("limit"), 1, 48, 24);
      const items = b.offerings
        .filter((o) => !category || (o.category ?? "").toLowerCase() === category)
        .slice(0, limit)
        .map((o) => ({ id: o.id, name: o.name, description: o.description, price: o.price, imageUrl: o.imageUrl && CLOUDINARY.test(o.imageUrl) ? o.imageUrl : null, category: o.category, available: o.available }));
      return json({ items });
    }
    case "reviews": {
      const limit = clampInt(params.get("limit"), 1, 12, 6);
      return json({ summary: b.reviews.summary, items: b.reviews.items.slice(0, limit).map((r) => ({ author: r.author, text: r.text, rating: r.rating, date: r.date })) });
    }
    case "hours":
      return json({ hours: b.hours });
    case "contact":
      // Only what a visitor can already see on a site: the WhatsApp number and the address. Never the owner's phone or email.
      return json({ whatsapp: b.contact.whatsapp, address: b.contact.address, geo: b.contact.geo });
    default:
      return json({ error: { code: "not_found", message: "Unknown data." } }, 404);
  }
}
