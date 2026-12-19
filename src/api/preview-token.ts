/**
 * Signed preview tokens (docs/public-api.md section 6). The API mints a short-lived EdDSA JWT; the renderer
 * holds only the PUBLIC key(s). Without a valid token `?preview=1` is ignored and the normal page renders.
 *
 *   header  { alg: "EdDSA", typ: "luran-preview", kid? }
 *   claims  { iss: "luran-api", aud: "luran-renderer-preview", sub: <siteId>, ver: <versionId>, iat, exp, jti }
 *   rules   signature valid for a configured key, exp in the future, exp - iat <= 30 min, iat not in the future
 *           (60 s skew), sub equals the site the host resolves to.
 * Keys: PREVIEW_PUBLIC_KEYS = JSON {"<kid>": "<PEM>"} (rotation by kid), or PREVIEW_PUBLIC_KEY = one PEM (newlines may be written as backslash-n; matches any kid).
 */
import { createPublicKey, verify, type KeyObject } from "node:crypto";

export type PreviewClaims = { sub: string; ver: string; exp: number; iat: number; jti: string };
export type PreviewResult = { ok: true; claims: PreviewClaims } | { ok: false; reason: string };

const MAX_LIFETIME_S = 30 * 60;
const SKEW_S = 60;

function keys(): Map<string, KeyObject> {
  const out = new Map<string, KeyObject>();
  const add = (kid: string, pem: string) => {
    try {
      out.set(kid, createPublicKey(pem));
    } catch {
      /* a malformed key is skipped, never fatal */
    }
  };
  try {
    const many = process.env.PREVIEW_PUBLIC_KEYS ? (JSON.parse(process.env.PREVIEW_PUBLIC_KEYS) as Record<string, string>) : {};
    for (const [kid, pem] of Object.entries(many)) add(kid, pem);
  } catch {
    /* ignore */
  }
  if (process.env.PREVIEW_PUBLIC_KEY) add("", process.env.PREVIEW_PUBLIC_KEY.replace(/\\n/g, "\n"));
  return out;
}

const b64 = (s: string) => Buffer.from(s, "base64url");

export function verifyPreviewToken(token: string, expect: { siteId: string; now?: number; keys?: Map<string, KeyObject> }): PreviewResult {
  if (token.length > 2000) return { ok: false, reason: "too_long" };
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  let header: { alg?: string; typ?: string; kid?: string };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(b64(parts[0]).toString());
    claims = JSON.parse(b64(parts[1]).toString());
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (header.alg !== "EdDSA" || header.typ !== "luran-preview") return { ok: false, reason: "bad_header" };
  const ring = expect.keys ?? keys();
  // A token with a kid uses the key registered under it. The single-key form (PREVIEW_PUBLIC_KEY) has no kid, and the API always sends one
  // (SITE_PREVIEW_KEY_ID, default "k1"), so that one key is the fallback for any kid; with only PREVIEW_PUBLIC_KEYS an unknown kid stays refused.
  const unkeyed = ring.get("");
  const candidates = header.kid === undefined ? [...ring.values()] : ring.has(header.kid) ? [ring.get(header.kid)!] : unkeyed ? [unkeyed] : [];
  if (candidates.length === 0) return { ok: false, reason: "unknown_key" };
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const sig = b64(parts[2]);
  if (!candidates.some((k) => verify(null, signed, k, sig))) return { ok: false, reason: "bad_signature" };
  const now = Math.floor((expect.now ?? Date.now()) / 1000);
  const { iss, aud, sub, ver, iat, exp, jti } = claims as Record<string, unknown>;
  if (iss !== "luran-api" || aud !== "luran-renderer-preview") return { ok: false, reason: "bad_claims" };
  if (typeof sub !== "string" || typeof ver !== "string" || typeof jti !== "string" || typeof iat !== "number" || typeof exp !== "number") return { ok: false, reason: "bad_claims" };
  if (exp <= now) return { ok: false, reason: "expired" };
  if (iat > now + SKEW_S) return { ok: false, reason: "issued_in_future" };
  if (exp - iat > MAX_LIFETIME_S) return { ok: false, reason: "lifetime_too_long" };
  if (sub !== expect.siteId) return { ok: false, reason: "wrong_site" };
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(ver)) return { ok: false, reason: "bad_claims" };
  return { ok: true, claims: { sub, ver, exp, iat, jti } };
}
