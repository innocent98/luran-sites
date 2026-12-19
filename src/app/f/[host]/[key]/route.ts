/**
 * POST /_luran/forms/{key}  (docs/public-api.md section 4)
 *
 * The browser posts here on its own origin (no CORS); the proxy rewrites the tenant host's request to
 * /f/<host>/<key>. This handler is the trust boundary between a visitor and the API:
 *   - same-origin only (Sec-Fetch-Site / Origin), JSON only, at most 16 KiB
 *   - the visitor's IP comes ONLY from the header named by RENDERER_CLIENT_IP_HEADER (src/api/forms.ts), validated
 *   - only the documented top-level keys are forwarded; the API's answer is mapped to documented shapes only
 *   - never cached, never logged with visitor data
 */
import { apiBase, rendererKey, sourceMode } from "@/api/config";
import { peekHost } from "@/api/client";
import { clientIp, idempotencyKey, mapUpstream, readCapped, sameOrigin, type FormReply } from "@/api/forms";
import { normalizeHost } from "@/api/host";

const MAX_BYTES = 16 * 1024;
const TIMEOUT_MS = 8000;
const KEY_RE = /^[a-z][a-z0-9-]{0,39}$/;

const reply = (r: FormReply) =>
  Response.json(r.body, { status: r.status, headers: { "cache-control": "no-store", "x-robots-tag": "noindex", ...(r.retryAfter ? { "retry-after": r.retryAfter } : {}) } });
const err = (status: number, code: string, message: string, retryAfter?: string) => reply({ status, body: { error: { code, message } }, retryAfter });

export async function POST(req: Request, ctx: { params: Promise<{ host: string; key: string }> }) {
  const { host: rawHost, key } = await ctx.params;
  const host = normalizeHost(decodeURIComponent(rawHost));
  if (!host || !KEY_RE.test(key)) return err(404, "form_not_found", "This form is not available.");
  if (!sameOrigin(req.headers, host)) return err(403, "forbidden", "This request is not allowed.");
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return err(415, "unsupported_media_type", "Send application/json.");

  const text = await readCapped(req, MAX_BYTES);
  if (text === null) return err(413, "payload_too_large", "That is too much to send at once.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return err(422, "validation_failed", "Please check the highlighted fields.");
  }
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  const fields = b?.fields && typeof b.fields === "object" && !Array.isArray(b.fields) ? b.fields : null;
  if (!b || !fields) return err(422, "validation_failed", "Please check the highlighted fields.");

  // Before anything is sent to the API: the IP must come from the one header the operator trusts (src/api/forms.ts).
  const ip = clientIp(req.headers);
  if (!ip.ok) {
    console.error(`forms: refusing to submit (${ip.reason})`); // names a header, never a value
    return ip.status === 503
      ? err(503, "form_unavailable", "We could not send that just now. Please try again in a minute.", "60")
      : err(400, "invalid_request", "We could not send that. Please try again.");
  }

  if (sourceMode() === "disk") return err(503, "form_unavailable", "Forms need the live API; none is configured.", "60");
  let gate;
  try {
    gate = await peekHost(host);
  } catch {
    return err(503, "form_unavailable", "We could not send that just now. Please try again in a minute.", "60");
  }
  if (gate.kind !== "published") return err(404, "form_not_found", "This form is not available.");

  const forward: Record<string, unknown> = { fields };
  if (typeof b.hp === "string") forward.hp = b.hp.slice(0, 200);
  if (typeof b.startedAt === "string" && b.startedAt.length <= 40) forward.startedAt = b.startedAt;
  if (typeof b.page === "string") forward.page = b.page.slice(0, 200);
  if (typeof b.turnstileToken === "string") forward.turnstileToken = b.turnstileToken.slice(0, 2048);

  const idem = idempotencyKey(req.headers.get("idempotency-key"));
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/public/sites/${encodeURIComponent(gate.siteId)}/collections/${encodeURIComponent(key)}/entries`, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "x-renderer-key": rendererKey(),
        "x-luran-client-ip": ip.ip,
        "x-luran-host": host,
        ...(idem ? { "idempotency-key": idem } : {}),
      },
      body: JSON.stringify(forward),
    });
  } catch {
    return err(503, "form_unavailable", "We could not send that just now. Please try again in a minute.", "30");
  }
  return reply(mapUpstream(res.status, await res.json().catch(() => null), res.headers.get("retry-after")));
}
