/**
 * Multi-tenant front door.
 *
 *   renderer host (bare sites domain, 127.0.0.1, RENDERER_HOSTS)  -> pass through (landing, editor, /api/*)
 *   tenant host                                                    -> gate (published? suspended? ...) then rewrite
 *       published                 -> /t/<host>/<path>     ISR page, tagged host:<host>, 60 s safety TTL
 *       published + ?preview=1    -> /p/<host>/<path>     dynamic page (never cached; token check lives there)
 *       anything else             -> a self-contained status page with the REAL status (404/410/503)
 *
 * The gate exists because an ISR page cannot set 410/503. Internal prefixes /t and /p are not reachable directly.
 */
import { NextResponse, type NextRequest } from "next/server";
import { peekHost } from "@/api/client";
import { isRendererHost, normalizeHost } from "@/api/host";
import { sourceMode } from "@/api/config";
import { verifyPreviewToken } from "@/api/preview-token";
import { previewHeaders, tenantHeaders } from "@/api/security-headers";
import { statusResponse } from "@/api/status-html";

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|assets/|fonts/).*)"],
};

const PV_COOKIE = "luran_pv";
const PV_HEADER = "x-luran-preview-ver";

/** Unsigned previews exist only for the local editor harness reading sites/*.json. */
const unsignedPreviewAllowed = () => sourceMode() === "disk" && (process.env.NODE_ENV !== "production" || process.env.PREVIEW_ALLOW_UNSIGNED === "1");

/**
 * A preview token (`pt`) is a bearer credential, so a request that carries one is hardened whatever its outcome:
 * never cacheable (no ISR, no shared cache) and never leaked through Referer. The token is also dropped from every
 * URL the renderer builds (rewrite targets, redirects), so it cannot reach a cache key, a render, a log line or an
 * error report from inside this app. Edge access logs are outside it: see docs/public-api.md section 6.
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
  return req.nextUrl.searchParams.has("pt") ? harden(res) : res;
}

async function route(req: NextRequest): Promise<Response> {
  const host = normalizeHost(req.headers.get("host"));
  if (!host) return new Response("Bad request", { status: 400 });
  const { pathname, search, searchParams } = req.nextUrl;

  // Internal route prefixes are never addressable from outside.
  if (pathname === "/t" || pathname.startsWith("/t/") || pathname === "/p" || pathname.startsWith("/p/")) {
    return new Response("Not found", { status: 404 });
  }
  if (isRendererHost(host)) return NextResponse.next();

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
    if (searchParams.get("preview") === "1" && pt && (gate.kind === "published" || gate.kind === "unpublished" || gate.kind === "invalid_spec")) {
      const v = verifyPreviewToken(pt, { siteId: gate.siteId });
      if (v.ok) {
        // Host-only, httpOnly, Secure. SameSite=None; Partitioned (not Lax) because the dashboard embeds the preview
        // in a cross-site iframe, where a Lax cookie is never sent. Lives no longer than the token (30 min at most).
        res.cookies.set(PV_COOKIE, pt, { httpOnly: true, secure: true, sameSite: "none", partitioned: true, path: "/", maxAge: Math.max(1, v.claims.exp - Math.floor(Date.now() / 1000)) });
        for (const [k, val] of Object.entries(previewHeaders())) res.headers.set(k, val);
      }
    }
    return res;
  }

  // ?preview=1 is honoured only with a signed cookie (or the local disk harness). Anything else is ignored.
  if (searchParams.get("preview") === "1" && gate.kind !== "not_found" && gate.kind !== "suspended") {
    const rest = `${pathname === "/" ? "" : pathname}`;
    if (unsignedPreviewAllowed() && gate.kind === "published") {
      return NextResponse.rewrite(new URL(`/p/${host}${rest}${search}`, req.url), { headers: previewHeaders() });
    }
    const cookie = req.cookies.get(PV_COOKIE)?.value;
    const v = cookie ? verifyPreviewToken(cookie, { siteId: gate.siteId }) : null;
    if (v?.ok) {
      const requestHeaders = new Headers(req.headers);
      requestHeaders.set(PV_HEADER, v.claims.ver); // set after any client-supplied value: overwritten, never trusted
      return NextResponse.rewrite(new URL(`/p/${host}${rest}${search}`, req.url), { request: { headers: requestHeaders }, headers: previewHeaders() });
    }
  }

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
      if (gate.primaryHost && gate.primaryHost !== host && normalizeHost(gate.primaryHost) === gate.primaryHost) {
        // The primary host is a public name (no port); path and query are kept.
        return NextResponse.redirect(`${req.nextUrl.protocol}//${gate.primaryHost}${pathname}${search}`, 308);
      }
      // Strip the preview flag's effect: a non-preview request never sees the version header.
      const requestHeaders = new Headers(req.headers);
      requestHeaders.delete(PV_HEADER);
      const target = new URL(`/t/${host}${pathname === "/" ? "" : pathname}${search}`, req.url);
      return NextResponse.rewrite(target, { request: { headers: requestHeaders }, headers: tenantHeaders() });
    }
  }
}
