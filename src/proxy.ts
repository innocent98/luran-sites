/**
 * Multi-tenant front door.
 *
 *   renderer host (bare sites domain, 127.0.0.1, RENDERER_HOSTS)  -> pass through (landing, editor, /api/*)
 *   tenant host                                                    -> gate (published? suspended? ...) then rewrite
 *       published                 -> /t/<host>/<path>     ISR page, tagged host:<host>, 60 s safety TTL
 *       published + ?preview=1    -> /p/<host>/<path>     dynamic page (never cached; token check lives there)
 *       anything else             -> a self-contained status page with the REAL status (404/410/503)
 *
 * Bundle sites (the chat-first builder; the published version carries a `bundle`) are rewritten to /lsb/* route handlers that
 * answer with raw HTML under the strict bundle CSP instead of to /t and /p:
 *       published bundle          -> /lsb/doc/<host>/<path>       HTML
 *       signed preview of one     -> /lsb/preview/<host>/<path>   HTML, never cached
 *       /_luran/site.<hash>.css|js, /_luran/parts.<hash>.js     -> /lsb/asset/<host>/<file>
 *       /_luran/data/{products|reviews|hours|contact}           -> /lsb/data/<host>/<kind>
 *       /_luran/{widget.js,widget-init.js}                       -> /lsb/asset/<host>/<file>   (live bundle sites only; the chat widget, same origin)
 *       /_luran/widget-api/widget/public/config/<tenant>        -> /lsb/wapi/<host>/<tenant>  (live bundle sites only; GET)
 *       the same two, for a signed preview of a draft             -> /lsb/passet and /lsb/pdata (cookie-gated, never publicly cached)
 *
 *       POST /_luran/checkout                                   -> /lsb/checkout/<host>          410 checkout_moved (it is on the secure address now)
 *       GET  /_luran/checkout/config                            -> /lsb/checkout-config/<host>   may this shop show a cart, and where Checkout goes
 *       GET  /_luran/checkout/status?reference=                 -> /lsb/checkout-status/<host>   one order's state, for the return page
 *       GET  /_luran/checkout/return?reference=                 -> /lsb/checkout-return/<host>   the page Paystack sends the buyer back to (no Referer, never cached)
 *
 * The SECURE address of a site (`<slug>--secure.<sites domain>`, `secure.<customer domain>`) is a different world, decided before
 * anything above and never touching it: no bundle, preview, form, widget, data or 308. Every answer carries secureHeaders().
 * One exception: a `secure.` name the API does not know as a secure address may be a customer's own domain (`secure.com.ng`), so
 * it is then handled as any public host. A `--secure` label never is.
 *       /                                          303 to the public site
 *       GET|POST /_luran/checkout                  -> /lsb/secure-checkout/<host>
 *       GET      /_luran/checkout/return           -> /lsb/secure-return/<host>
 *       GET      /_luran/order                     -> /lsb/secure-order/<host>       the order tracking page (offline shops too)
 *       GET|POST /_luran/sign-in                   -> /lsb/secure-sign-in/<host>     ask for a sign-in link (offline shops too)
 *       GET|POST /_luran/sign-in/confirm           -> /lsb/secure-confirm/<host>     the emailed link (offline shops too)
 *       GET|POST /_luran/account                   -> /lsb/secure-account/<host>     the buyer's account (offline shops too)
 *       GET      /_luran/secure.<hash>.css         -> /lsb/secure-css/<host>/<file>
 *       anything else                              404
 *
 * The gate exists because an ISR page cannot set 410/503. Internal prefixes /t, /p, /f and /lsb are not reachable directly.
 *   POST /_luran/forms/<key> (published tenant host) -> /f/<host>/<key>   form submission handler (docs/public-api.md section 4)
 *   GET  /_luran/forms/<key>/start                   -> /f/<host>/<key>/start   signs when the form was shown
 */
import { NextResponse, type NextRequest } from "next/server";
import { peekHost, peekSecureHost, previewFormat } from "@/api/client";
import { isRendererHost, normalizeHost } from "@/api/host";
import { sourceMode } from "@/api/config";
import { claimPreviewJti, framedOrUnknown, singleUseEnabled } from "@/api/preview-guard";
import { verifyPreviewToken } from "@/api/preview-token";
import { bundleHeaders, bundlePreviewHeaders, checkoutReturnHeaders, previewHeaders, previewFrameAncestors, tenantHeaders } from "@/api/security-headers";
import { statusResponse } from "@/api/status-html";
import { originOf } from "@/bundle/serve";
import { secureHeaders } from "@/secure/headers";
import { isSecureHost, mayBeWebsite } from "@/secure/host";
import { securePage } from "@/secure/page";
import { defaultTheme } from "@/secure/theme";

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|assets/|fonts/).*)",
    // The paths left out above are served without the proxy. On a secure host they must not be: it answers three paths and no more.
    // (The pattern may only over-match: route() passes a public host straight on.)
    { source: "/((?:_next/static|_next/image|favicon.ico|assets/|fonts/).*)", has: [{ type: "host", value: "(?:secure\\..*|[^.]*--secure\\..*)" }] },
  ],
};

const STATIC = /^\/(?:_next\/static|_next\/image|favicon\.ico|assets\/|fonts\/)/;
const SECURE_PAGES: Record<string, { route: string; methods: string[] }> = {
  "/_luran/checkout": { route: "secure-checkout", methods: ["GET", "HEAD", "POST"] },
  "/_luran/checkout/return": { route: "secure-return", methods: ["GET", "HEAD"] },
  "/_luran/order": { route: "secure-order", methods: ["GET", "HEAD"] },
  "/_luran/sign-in": { route: "secure-sign-in", methods: ["GET", "HEAD", "POST"] },
  "/_luran/sign-in/confirm": { route: "secure-confirm", methods: ["GET", "HEAD", "POST"] },
  "/_luran/account": { route: "secure-account", methods: ["GET", "HEAD", "POST"] },
};
const SECURE_CSS = /^\/_luran\/(secure\.[0-9a-f]{12}\.css)$/;

const PV_COOKIE = "luran_pv";
const PV_HEADER = "x-luran-preview-ver";

/** Unsigned previews exist only for the local editor harness reading sites/*.json. */
const unsignedPreviewAllowed = () => sourceMode() === "disk" && (process.env.NODE_ENV !== "production" || process.env.PREVIEW_ALLOW_UNSIGNED === "1");

/**
 * A preview token (`pt`) is a bearer credential, so a request that carries one is hardened whatever its outcome:
 * never cacheable (no ISR, no shared cache) and never leaked through Referer. The token is also dropped from every
 * URL the renderer builds (rewrite targets, redirects), so it cannot reach a cache key, a render, a log line or an
 * error report from inside this app. Edge access logs are outside it: see docs/public-api.md section 6.
 *
 * The same goes for every response to a request that asks for `?preview=1`, whatever happens to it: the signed draft,
 * a refusal, the 303 that sets the cookie, and the published page it falls back to when the cookie is missing or the
 * browser does not say "iframe". A shared cache must never learn that `?preview=1` URL, or serve a draft or a
 * fallback to someone else under it.
 */
function harden(res: Response): Response {
  res.headers.set("cache-control", "private, no-store");
  res.headers.set("referrer-policy", "no-referrer");
  res.headers.set("x-robots-tag", "noindex, nofollow");
  return res;
}

/** The same URL without any `pt`, on the host the visitor used. Never a trailing `?`. */
function withoutToken(req: NextRequest): string {
  const qs = new URLSearchParams(req.nextUrl.searchParams);
  qs.delete("pt");
  const q = qs.toString();
  return `${req.nextUrl.protocol}//${req.headers.get("host")}${req.nextUrl.pathname}${q ? `?${q}` : ""}`;
}

export async function proxy(req: NextRequest) {
  const res = await route(req);
  const sp = req.nextUrl.searchParams;
  return sp.has("pt") || sp.get("preview") === "1" ? harden(res) : res;
}

/** The preview credential the browser holds for this site (a signed cookie), or null. */
function previewClaims(req: NextRequest, siteId: string) {
  const cookie = req.cookies.get(PV_COOKIE)?.value;
  return cookie ? verifyPreviewToken(cookie, { siteId }) : null;
}

const ASSET_FILE = /^\/_luran\/((?:site\.[0-9a-f]{12}\.(?:css|js)|parts\.[0-9a-f]{12}\.js|preview-bridge\.js|widget\.js|widget-init\.js))$/;
const WIDGET_API = /^\/_luran\/widget-api\/widget\/public\/config\/([A-Za-z0-9_-]{8,64})$/;
const DATA_KIND = /^\/_luran\/data\/(products|reviews|hours|contact)$/;

type GateOf = Awaited<ReturnType<typeof peekHost>>;

/** Nothing the proxy itself answers or rewrites under /_luran, and none of its redirects, is ever a document that may load or be framed. */
const LOCKED_CSP = "default-src 'none'; frame-ancestors 'none'";

/** The files and data under /_luran/ (forms are handled before this). */
function luranResource(req: NextRequest, host: string, pathname: string, gate: GateOf): Response {
  const json = (status: number, code: string, message: string, extra: Record<string, string> = {}) =>
    Response.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store", "content-security-policy": LOCKED_CSP, ...extra } });
  const asset = ASSET_FILE.exec(pathname);
  const data = DATA_KIND.exec(pathname);
  const wapi = WIDGET_API.exec(pathname);
  if (!asset && !data && !wapi) return json(404, "not_found", "Not found.");
  if (req.method !== "GET" && req.method !== "HEAD") return json(405, "method_not_allowed", "Use GET.", { allow: "GET, HEAD" });
  if (gate.kind === "not_found" || gate.kind === "suspended") return json(404, "not_found", "Not found.");

  const liveBundle = gate.kind === "published" && gate.format === "bundle";
  let target: string;
  const requestHeaders = new Headers(req.headers);
  requestHeaders.delete(PV_HEADER);
  if (wapi && !liveBundle) return json(404, "not_found", "Not found."); // no chat widget in a preview, nor on a site that is not a live bundle
  if (asset && /^(widget|widget-init)\.js$/.test(asset[1]) && !liveBundle) return json(404, "not_found", "Not found.");
  // The owner's preview (signed cookie for THIS site) reads the draft: its own css and js, the bridge and the data come from the
  // cookie-gated routes, also while the site is live. Everything else, and every other visitor, gets the public routes.
  const previewable = gate.kind === "published" || gate.kind === "unpublished" || gate.kind === "invalid_spec";
  const v = previewable && !wapi && !(asset && /^(widget|widget-init)\.js$/.test(asset[1])) ? previewClaims(req, gate.siteId) : null;
  const draftFile = asset && !asset[1].startsWith("parts.");
  if (liveBundle && !(v?.ok && (draftFile || data))) {
    target = wapi ? `/lsb/wapi/${host}/${wapi[1]}` : asset ? `/lsb/asset/${host}/${asset[1]}` : `/lsb/data/${host}/${data![1]}`;
  } else {
    // Not served publicly: only the preview of a site (a draft being edited, possibly before its first publish) may ask, and only
    // with the signed cookie it earned. Anyone else gets a plain 404.
    if (!v?.ok) return json(404, "not_found", "Not found.");
    requestHeaders.set(PV_HEADER, v.claims.ver);
    // The runtime is the same static file for everyone; the bridge and a site's own files are read through the cookie-gated
    // routes, which never send a public cache header.
    target = asset ? `/lsb/${draftFile ? "passet" : "asset"}/${host}/${asset[1]}` : `/lsb/pdata/${host}/${data![1]}`;
  }
  return NextResponse.rewrite(new URL(`${target}${req.nextUrl.search}`, req.url), { request: { headers: requestHeaders }, headers: { "x-content-type-options": "nosniff", "content-security-policy": LOCKED_CSP } });
}

/** A short Luran message on a secure host, in the same shell and under the same headers as every other page there. */
function secureMessage(status: number, message: string, publicOrigin: string | null): Response {
  const theme = defaultTheme(publicOrigin ?? "");
  const body = `<h1>${message}</h1><p>Please try again later.</p>`;
  return new Response(securePage(theme, { title: "Unavailable", body }), { status, headers: { ...secureHeaders(), "content-type": "text/html; charset=utf-8" } });
}

/**
 * The secure address. Nothing here reads a preview token or cookie, asks what the public site looks like, or follows a primary
 * host: the path is one of a fixed few or it is a 404, and the site is whatever the API says THIS host belongs to.
 * null: the API knows no secure address here and the name may be a website of its own, so the public rules decide.
 */
async function secureRoute(req: NextRequest, host: string): Promise<Response | null> {
  const { pathname } = req.nextUrl;
  const plain = (status: number, body: string, extra: Record<string, string> = {}) =>
    new Response(body, { status, headers: { ...secureHeaders(), "content-type": "text/plain; charset=utf-8", ...extra } });
  const page = Object.hasOwn(SECURE_PAGES, pathname) ? SECURE_PAGES[pathname] : null;
  const css = SECURE_CSS.exec(pathname);
  const known = pathname === "/" || page !== null || css !== null;
  const website = mayBeWebsite(host);
  if (!known && !website) return plain(404, "Not found.");

  let site;
  try {
    site = await peekSecureHost(host);
  } catch {
    return secureMessage(503, "We could not load this shop", null);
  }
  if (site.kind === "not_found") return website ? null : plain(404, "Not found.");
  if (!known) return plain(404, "Not found.");

  const methods = page?.methods ?? ["GET", "HEAD"];
  if (!methods.includes(req.method)) return plain(405, "Method not allowed.", { allow: methods.join(", ") });

  const publicOrigin = originOf({ primaryHost: site.publicHost, host: site.publicHost });
  if (pathname === "/") return new Response(null, { status: 303, headers: { ...secureHeaders(), location: `${publicOrigin}/` } });
  // An offline shop sells nothing. A buyer who paid may still ask what became of the order.
  if (pathname === "/_luran/checkout" && site.state !== "published") return secureMessage(503, "This shop is not taking orders right now", publicOrigin);

  const query = new URLSearchParams(req.nextUrl.search);
  const had = query.has("pt");
  query.delete("pt");
  const search = had ? (query.size ? `?${query}` : "") : req.nextUrl.search;
  const requestHeaders = new Headers(req.headers);
  requestHeaders.delete(PV_HEADER);
  const target = page ? `/lsb/${page.route}/${host}${search}` : `/lsb/secure-css/${host}/${css![1]}`;
  return NextResponse.rewrite(new URL(target, req.url), { request: { headers: requestHeaders }, headers: secureHeaders() });
}

async function route(req: NextRequest): Promise<Response> {
  const host = normalizeHost(req.headers.get("host"));
  const { pathname, search, searchParams } = req.nextUrl;
  if (STATIC.test(pathname) && !(host && isSecureHost(host))) return NextResponse.next();
  if (!host) return new Response("Bad request", { status: 400 });

  // Internal route prefixes are never addressable from outside.
  const internal = /^\/([tpf]|lsb)(\/|$)/.test(pathname);
  const noSuchPage = () => new Response("Not found", { status: 404 });
  if (isRendererHost(host)) return internal ? noSuchPage() : NextResponse.next();
  // Before the public gate: a secure address never reaches anything below.
  if (isSecureHost(host)) {
    const secure = await secureRoute(req, host);
    if (secure) return secure;
    if (STATIC.test(pathname)) return NextResponse.next(); // a website after all: its static files, as on any public host
  }
  // After the secure address has had its say (its own 404 carries its headers); before anything public.
  if (internal) return noSuchPage();

  let gate;
  try {
    gate = await peekHost(host);
  } catch {
    return statusResponse("unavailable");
  }

  // A token never travels further than this function. Valid for this site: it becomes a cookie and the URL is
  // cleaned. Anything else (expired, wrong site, no preview flag, junk): the URL is cleaned and the page renders as
  // it would without a token, so a bad token can neither show a draft nor end up in a cached page.
  if (searchParams.has("pt")) {
    const pt = searchParams.get("pt") ?? "";
    const res = NextResponse.redirect(withoutToken(req), 303);
    res.headers.set("content-security-policy", LOCKED_CSP);
    if (searchParams.get("preview") === "1" && pt && framedOrUnknown(req.headers) && (gate.kind === "published" || gate.kind === "unpublished" || gate.kind === "invalid_spec")) {
      const v = verifyPreviewToken(pt, { siteId: gate.siteId });
      // PREVIEW_SINGLE_USE=1: a token is exchanged once; reloads use the cookie, which never claims anything.
      if (v.ok && (!singleUseEnabled() || claimPreviewJti(v.claims.jti, v.claims.exp))) {
        // Host-only, httpOnly, Secure. SameSite=None; Partitioned (not Lax) because the dashboard embeds the preview
        // in a cross-site iframe, where a Lax cookie is never sent. Lives no longer than the token (30 min at most).
        res.cookies.set(PV_COOKIE, pt, { httpOnly: true, secure: true, sameSite: "none", partitioned: true, path: "/", maxAge: Math.max(1, v.claims.exp - Math.floor(Date.now() / 1000)) });
        for (const [k, val] of Object.entries(previewHeaders())) res.headers.set(k, val);
        res.headers.set("content-security-policy", `default-src 'none'; frame-ancestors ${previewFrameAncestors()}`);
      }
    }
    return res;
  }

  // ?preview=1 is honoured only with a signed cookie (or the local disk harness), and only inside an iframe where the
  // browser says so (Sec-Fetch-Dest). Anything else is ignored: the normal published page renders.
  if (searchParams.get("preview") === "1" && gate.kind !== "not_found" && gate.kind !== "suspended" && (framedOrUnknown(req.headers) || unsignedPreviewAllowed())) {
    const rest = `${pathname === "/" ? "" : pathname}`;
    if (unsignedPreviewAllowed() && gate.kind === "published") {
      return NextResponse.rewrite(new URL(`/p/${host}${rest}${search}`, req.url), { headers: previewHeaders() });
    }
    const v = previewClaims(req, gate.siteId);
    if (v?.ok) {
      const requestHeaders = new Headers(req.headers);
      requestHeaders.set(PV_HEADER, v.claims.ver); // set after any client-supplied value: overwritten, never trusted
      // A version is either a spec (the Next page /p) or a bundle (raw HTML under the bundle CSP): ask which, once per version.
      if ((await previewFormat(gate.siteId, v.claims.ver)) === "bundle") {
        return NextResponse.rewrite(new URL(`/lsb/preview/${host}${rest}${search}`, req.url), { request: { headers: requestHeaders }, headers: bundlePreviewHeaders() });
      }
      return NextResponse.rewrite(new URL(`/p/${host}${rest}${search}`, req.url), { request: { headers: requestHeaders }, headers: previewHeaders() });
    }
  }

  // Form submissions: POST /_luran/forms/<key> on the tenant's own host, rewritten to the internal handler.
  const form = /^\/_luran\/forms\/([a-z][a-z0-9-]{0,39})(\/start)?$/.exec(pathname);
  if (form) {
    const json = (status: number, code: string, message: string, extra: Record<string, string> = {}) =>
      Response.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store", "content-security-policy": LOCKED_CSP, ...extra } });
    if (form[2]) {
      // GET /_luran/forms/<key>/start: the signed "form shown" time (src/app/f/[host]/[key]/start/route.ts).
      if (req.method !== "GET") return json(405, "method_not_allowed", "Use GET.", { allow: "GET" });
      if (gate.kind !== "published") return json(404, "form_not_found", "This form is not available.");
      return NextResponse.rewrite(new URL(`/f/${host}/${form[1]}/start`, req.url), { headers: { "cache-control": "no-store" } });
    }
    if (req.method !== "POST") return json(405, "method_not_allowed", "Use POST.", { allow: "POST" });
    if (gate.kind !== "published") return json(404, "form_not_found", "This form is not available.");
    return NextResponse.rewrite(new URL(`/f/${host}/${form[1]}`, req.url), { headers: { "cache-control": "no-store" } });
  }

  // Paying (docs/sop/site-checkout-part.md): only a live bundle site takes payments. The tenant is this request's host, never the body.
  const pay = /^\/_luran\/checkout(?:\/(status|return|config))?$/.exec(pathname);
  if (pay) {
    const json = (status: number, code: string, message: string, extra: Record<string, string> = {}) =>
      Response.json({ error: { code, message } }, { status, headers: { "cache-control": "no-store", "content-security-policy": LOCKED_CSP, "referrer-policy": "no-referrer", ...extra } });
    const want = pay[1] ? "GET" : "POST";
    if (req.method !== want && !(want === "GET" && req.method === "HEAD")) return json(405, "method_not_allowed", `Use ${want}.`, { allow: want });
    if (gate.kind !== "published" || gate.format !== "bundle") return json(404, "shop_not_found", "This shop is not available.");
    if (pay[1] === "return") {
      // The query (the order reference) is NOT passed on to the internal route: only the browser's script reads it.
      return NextResponse.rewrite(new URL(`/lsb/checkout-return/${host}`, req.url), { headers: checkoutReturnHeaders() });
    }
    if (pay[1] === "config") return NextResponse.rewrite(new URL(`/lsb/checkout-config/${host}`, req.url), { headers: { "referrer-policy": "no-referrer" } }); // the handler sets the cache header: a clean answer may be kept a minute
    return NextResponse.rewrite(new URL(pay[1] ? `/lsb/checkout-status/${host}${search}` : `/lsb/checkout/${host}`, req.url), { headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  }

  // /_luran/*: the files and data of a bundle site. Everything under /_luran that is not claimed here is a plain 404 (the spec
  // renderer never served anything there either).
  if (pathname.startsWith("/_luran/")) return luranResource(req, host, pathname, gate);

  switch (gate.kind) {
    case "not_found":
      return statusResponse("not_found");
    case "unpublished":
      return statusResponse("unpublished");
    case "suspended":
      return statusResponse(gate.reason === "abuse" ? "suspended_abuse" : "suspended_paused");
    case "invalid_spec":
      return statusResponse("needs_attention");
    case "published": {
      // A preview request (`?preview=1`) is never sent to the primary host: the answer is served in place. The draft is only ever
      // meant to be seen on the host the token was minted for, and a client that follows a 308 (a headless browser) would be sent to a
      // name the customer controls.
      const staysHere = searchParams.get("preview") === "1";
      if (!staysHere && gate.primaryHost && gate.primaryHost !== host && normalizeHost(gate.primaryHost) === gate.primaryHost) {
        // The primary host is a public name (no port); path and query are kept.
        const moved = NextResponse.redirect(`${req.nextUrl.protocol}//${gate.primaryHost}${pathname}${search}`, 308);
        moved.headers.set("content-security-policy", LOCKED_CSP);
        // Browsers keep a bare 308 for good. An address can be renamed back (a renamed site's old address redirects to the new one, and
        // the owner may take the old one again), and a visitor whose browser remembered "old -> new" would then loop. A minute keeps the
        // redirect cheap for shared links without making a rename permanent in anyone's browser.
        moved.headers.set("cache-control", "public, max-age=60");
        return moved;
      }
      // Strip the preview flag's effect: a non-preview request never sees the version header.
      const requestHeaders = new Headers(req.headers);
      requestHeaders.delete(PV_HEADER);
      if (gate.format === "bundle") {
        return NextResponse.rewrite(new URL(`/lsb/doc/${host}${pathname === "/" ? "" : pathname}${search}`, req.url), { request: { headers: requestHeaders }, headers: bundleHeaders() });
      }
      const target = new URL(`/t/${host}${pathname === "/" ? "" : pathname}${search}`, req.url);
      return NextResponse.rewrite(target, { request: { headers: requestHeaders }, headers: tenantHeaders() });
    }
  }
}
