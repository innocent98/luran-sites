/**
 * The two checks in front of every secure form: a token that must be in BOTH the `__Host-` cookie and the form, and a request that
 * does not say it came from anywhere but this secure host. Server only.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Hdrs } from "@/api/forms";

export const CSRF_COOKIE = "__Host-luran_csrf";

const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url

/** A fresh token for one rendered form. */
export const newCsrfToken = (): string => randomBytes(32).toString("base64url");

/** The `Set-Cookie` value. `__Host-` makes the browser require Secure, Path=/ and no Domain, so no sibling host can set it. */
export function csrfCookie(token: string): string {
  if (!TOKEN.test(token)) throw new Error("not a csrf token");
  return `${CSRF_COOKIE}=${token}; Path=/; Max-Age=7200; HttpOnly; Secure; SameSite=Lax`;
}

/** The token in a `Cookie` header, or null. */
export function readCsrfCookie(cookieHeader: string | null): string | null {
  for (const part of (cookieHeader ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at < 0 || part.slice(0, at).trim() !== CSRF_COOKIE) continue;
    const value = part.slice(at + 1).trim();
    return TOKEN.test(value) ? value : null;
  }
  return null;
}

/** True only when the form's field is the token the cookie holds. */
export function csrfMatches(cookieHeader: string | null, field: unknown): boolean {
  const cookie = readCsrfCookie(cookieHeader);
  if (!cookie || typeof field !== "string" || !TOKEN.test(field)) return false;
  return timingSafeEqual(Buffer.from(cookie), Buffer.from(field));
}

/**
 * May this post have come from a page of `https://<host>`? A second check behind the token (csrfMatches), which is ALWAYS required:
 * these two headers can only refuse. `Sec-Fetch-Site`, when sent, must be `same-origin`; `Origin`, when sent and not `null`, must be
 * this secure origin. The secure pages send `Referrer-Policy: no-referrer`, under which a browser posts a form with `Origin: null`,
 * even to its own host, and older browsers send no `Sec-Fetch-Site`, so neither can be demanded.
 */
export function sameSecureOrigin(h: Hdrs, host: string): boolean {
  const site = h.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  const origin = h.get("origin");
  return origin === null || origin === "null" || origin === `https://${host}`;
}
