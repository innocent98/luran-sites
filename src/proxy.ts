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

export async function proxy(req: NextRequest) {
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

  // ?preview=1 is honoured only with a signed token (or the local disk harness). Anything else is ignored.
  if (searchParams.get("preview") === "1" && gate.kind !== "not_found" && !(gate.kind === "suspended")) {
    const rest = `${pathname === "/" ? "" : pathname}`;
    if (unsignedPreviewAllowed() && gate.kind === "published") {
      return NextResponse.rewrite(new URL(`/p/${host}${rest}${search}`, req.url), { headers: previewHeaders() });
    }
    const pt = searchParams.get("pt");
    if (pt) {
      const v = verifyPreviewToken(pt, { siteId: gate.siteId });
      if (v.ok) {
        // Move the token out of the URL (history, Referer) into a host-only httpOnly cookie, then reload.
        const qs = new URLSearchParams(searchParams);
        qs.delete("pt");
        const clean = `${req.nextUrl.protocol}//${req.headers.get("host")}${pathname}?${qs.toString()}`;
        const res = NextResponse.redirect(clean, 303);
        res.cookies.set(PV_COOKIE, pt, { httpOnly: true, secure: true, sameSite: "none", partitioned: true, path: "/", maxAge: Math.max(1, v.claims.exp - Math.floor(Date.now() / 1000)) });
        for (const [k, val] of Object.entries(previewHeaders())) res.headers.set(k, val);
        return res;
      }
    } else {
      const cookie = req.cookies.get(PV_COOKIE)?.value;
      const v = cookie ? verifyPreviewToken(cookie, { siteId: gate.siteId }) : null;
      if (v?.ok) {
        const requestHeaders = new Headers(req.headers);
        requestHeaders.set(PV_HEADER, v.claims.ver); // set after any client-supplied value: overwritten, never trusted
        return NextResponse.rewrite(new URL(`/p/${host}${rest}${search}`, req.url), { request: { headers: requestHeaders }, headers: previewHeaders() });
      }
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
