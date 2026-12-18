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
import { statusResponse } from "@/api/status-html";

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|assets/).*)"],
};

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
        const to = new URL(req.nextUrl.toString());
        to.host = gate.primaryHost; // keeps the port out: the primary host is a public name
        to.port = "";
        return NextResponse.redirect(to, 308);
      }
      const prefix = searchParams.get("preview") === "1" ? "/p" : "/t";
      const target = new URL(`${prefix}/${host}${pathname === "/" ? "" : pathname}${search}`, req.url);
      return NextResponse.rewrite(target);
    }
  }
}
