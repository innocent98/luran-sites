/**
 * Shared by the editor API routes. The harness reads/writes local files and spends model credit,
 * so it is dev-only by default and every call is checked:
 *  - production: disabled unless EDITOR_ENABLED=1 AND the caller sends `x-editor-token` equal to
 *    EDITOR_TOKEN (constant-time compare). Never enable it without a token.
 *  - always: JSON content type on POST, and an `Origin` header (when present) that matches `Host`
 *    (blocks cross-site form posts / CSRF from another origin).
 * A real product needs tenant auth + rate limiting in front of this; see docs/spike/c-report.md.
 */
import { timingSafeEqual } from "node:crypto";

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

const deny = (status: number, message: string) => Response.json({ ok: false, kind: "error", message }, { status });

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function editorDisabled(request?: Request): Response | null {
  if (process.env.NODE_ENV === "production") {
    const token = process.env.EDITOR_TOKEN;
    if (process.env.EDITOR_ENABLED !== "1" || !token) return deny(404, "The editor harness is disabled in production.");
    if (!sameToken(request?.headers.get("x-editor-token") ?? "", token)) return deny(401, "missing or wrong editor token");
  }
  if (request) {
    const origin = request.headers.get("origin");
    const host = request.headers.get("host");
    // Dev: only loopback hosts (blocks DNS rebinding); production is behind the token above.
    if (process.env.NODE_ENV !== "production" && !(host && LOOPBACK_HOST.test(host))) return deny(403, "editor API is only served on localhost");
    if (request.method === "POST" && !origin) return deny(403, "missing Origin header");
    if (origin && host) {
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {
        /* falls through to refusal */
      }
      if (originHost !== host) return deny(403, "cross-origin request refused");
    }
    if (request.method === "POST" && !(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
      return deny(415, "content-type must be application/json");
    }
  }
  return null;
}
