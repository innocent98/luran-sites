/**
 * GET /_luran/forms/{key}/start  (docs/public-api.md section 4, "Signed startedAt")
 *
 * The browser calls this once when a form appears and sends the answer back as `startedAt` with the entry. The
 * handler needs no API call: it only signs "now" for this site and this form key with the renderer key
 * (src/api/started-at.ts). Same-origin only, never cached, nothing about the visitor is read or stored.
 */
import { peekHost } from "@/api/client";
import { rendererKey, sourceMode } from "@/api/config";
import { sameOrigin } from "@/api/forms";
import { normalizeHost } from "@/api/host";
import { signStartedAt } from "@/api/started-at";

const KEY_RE = /^[a-z][a-z0-9-]{0,39}$/;
const HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex" };
const err = (status: number, code: string, message: string, retryAfter?: string) =>
  Response.json({ error: { code, message } }, { status, headers: { ...HEADERS, ...(retryAfter ? { "retry-after": retryAfter } : {}) } });

export async function GET(req: Request, ctx: { params: Promise<{ host: string; key: string }> }) {
  const { host: rawHost, key } = await ctx.params;
  const host = normalizeHost(decodeURIComponent(rawHost));
  if (!host || !KEY_RE.test(key)) return err(404, "form_not_found", "This form is not available.");
  if (!sameOrigin(req.headers, host)) return err(403, "forbidden", "This request is not allowed.");

  const secret = rendererKey();
  if (!secret || sourceMode() === "disk") return err(503, "form_unavailable", "We could not send that just now. Please try again in a minute.", "60");
  let gate;
  try {
    gate = await peekHost(host);
  } catch {
    return err(503, "form_unavailable", "We could not send that just now. Please try again in a minute.", "60");
  }
  if (gate.kind !== "published") return err(404, "form_not_found", "This form is not available.");

  return Response.json({ startedAt: signStartedAt(secret, gate.siteId, key, Math.floor(Date.now() / 1000)) }, { status: 200, headers: HEADERS });
}
