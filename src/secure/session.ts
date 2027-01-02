/**
 * The cookies of buyer sign-in, all `__Host-` (Secure, Path=/, no Domain, so no sibling host can set one), HttpOnly, SameSite=Lax:
 *   __Host-luran_link      the emailed token, between opening the link and pressing "Sign in" (10 minutes)
 *   __Host-luran_session   the session the API gave (30 days). Only the API says whether it still is one
 *   __Host-luran_cart      ids and quantities of a cart, so signing in leads back to it (30 minutes). Never a name or a price
 * Server only.
 */
import { createHash } from "node:crypto";

export const LINK_COOKIE = "__Host-luran_link";
export const SESSION_COOKIE = "__Host-luran_session";
export const CART_COOKIE = "__Host-luran_cart";
/** 32 bytes, base64url: what the API mints, for links and for sessions. */
export const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const ENTRY = "[A-Za-z0-9_-]{1,64}:(?:[1-9]|[1-4][0-9]|50)";
// `.` between entries: neither an id nor a quantity holds one, and a cookie value should not hold a comma.
const CART = new RegExp(`^${ENTRY}(?:\\.${ENTRY}){0,39}$`);
const MAX_CART_CHARS = 1800; // the response headers must fit nginx's buffer

const cookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
export const clearCookie = (name: string) => cookie(name, "", 0);

function read(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at >= 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}
const token = (v: string | null) => (v && TOKEN.test(v) ? v : null);

export const linkCookie = (value: string) => cookie(LINK_COOKIE, value, 600);
export const readLink = (header: string | null) => token(read(header, LINK_COOKIE));
/** What the confirm form carries to name the link it was drawn for. */
export const linkHash = (value: string) => createHash("sha256").update(value).digest("hex");

export const sessionCookie = (value: string) => cookie(SESSION_COOKIE, value, 30 * 86_400);
export const readSession = (header: string | null) => token(read(header, SESSION_COOKIE));

/** The `Set-Cookie` that remembers this cart; one too long to keep clears any older one, so a stale cart is never brought back. */
export function cartCookie(items: { offering_id: string; qty: number }[]): string {
  const value = items.map((i) => `${i.offering_id}:${i.qty}`).join(".");
  return value.length <= MAX_CART_CHARS && CART.test(value) ? cookie(CART_COOKIE, value, 1800) : clearCookie(CART_COOKIE);
}
/** The remembered cart as the checkout address writes it (`<id>:<qty>,...`), or null. The checkout page checks it again. */
export function readCartItems(header: string | null): string | null {
  const value = read(header, CART_COOKIE);
  return value && value.length <= MAX_CART_CHARS && CART.test(value) ? value.split(".").join(",") : null;
}
