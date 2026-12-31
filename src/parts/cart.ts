/**
 * The shopper's cart. It lives in `localStorage["luran-cart"]`, the ONE storage key tenant code may use (the backend scan allows no
 * other), and nothing but this file reads or writes it. Everything read back is re-validated: the value is editable by the shopper, so
 * it is never trusted (a price in it is only for display; the server prices the order from the catalogue).
 *
 *   { "v": 1, "items": [ { "id": "<offering id>", "name": "Shirt", "qty": 2, "price": { "amount": 15000, "currency": "NGN" } } ] }
 *
 * `cartSummary` (logic.ts, used by <luran-whatsapp>) reads the same value and only needs `name` and `qty`.
 * The pure rules (parse, add, set quantity) take and return plain objects, so they are unit-tested in Node.
 */
import { clampInt, clip } from "./logic";

export const CART_KEY = "luran-cart";
export const MAX_LINES = 40;
export const MIN_QTY = 1;
export const MAX_QTY = 50;

export type Money = { amount: number; currency: string };
export type CartLine = { id: string; name: string; qty: number; price: Money };
export type Cart = { items: CartLine[] };
export type AddFailure = "currency" | "full" | "invalid";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CURRENCY = /^[A-Z]{3}$/;

export const emptyCart = (): Cart => ({ items: [] });

/** A whole quantity from MIN_QTY to MAX_QTY; anything else (NaN, a string, 0, 10^9) is clamped, never passed on. */
export function clampQty(n: unknown): number {
  const v = typeof n === "number" && Number.isFinite(n) ? Math.trunc(n) : typeof n === "string" ? clampInt(n, MIN_QTY, MAX_QTY, MIN_QTY) : MIN_QTY;
  return Math.min(MAX_QTY, Math.max(MIN_QTY, v));
}

const validMoney = (p: unknown): p is Money => {
  const m = p as Money | null;
  return !!m && typeof m === "object" && typeof m.amount === "number" && Number.isFinite(m.amount) && m.amount >= 0 && m.amount < 1e12 && typeof m.currency === "string" && CURRENCY.test(m.currency);
};

/** The stored text -> a clean cart: unknown fields dropped, duplicates merged, quantities clamped, at most 40 lines, ONE currency (the first line's). Never throws. */
export function parseCart(stored: string | null | undefined): Cart {
  if (!stored) return emptyCart();
  let data: unknown;
  try {
    data = JSON.parse(stored);
  } catch {
    return emptyCart();
  }
  const raw = (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(raw)) return emptyCart();
  const items: CartLine[] = [];
  let currency: string | null = null;
  for (const r of raw.slice(0, 200)) {
    const it = (r ?? {}) as Partial<CartLine>;
    if (typeof it.id !== "string" || !ID.test(it.id) || typeof it.name !== "string" || !validMoney(it.price)) continue;
    if (currency && it.price.currency !== currency) continue; // one currency per cart
    const name = clip(it.name, 120);
    if (!name) continue;
    const have = items.find((x) => x.id === it.id);
    if (have) {
      have.qty = clampQty(have.qty + clampQty(it.qty));
      continue;
    }
    if (items.length >= MAX_LINES) break;
    currency = it.price.currency;
    items.push({ id: it.id, name, qty: clampQty(it.qty), price: { amount: it.price.amount, currency: it.price.currency } });
  }
  return { items };
}

export const serializeCart = (c: Cart): string => JSON.stringify({ v: 1, items: c.items });

/** Add one of an offering. A different currency, a 41st distinct offering, or a malformed line is refused with the reason; the cart is returned unchanged. */
export function addLine(cart: Cart, line: { id: string; name: string; price: Money | null }, qty = 1): { cart: Cart; error?: AddFailure } {
  if (!ID.test(line.id) || !clip(line.name, 120) || !validMoney(line.price)) return { cart, error: "invalid" };
  const cur = cart.items[0]?.price.currency;
  if (cur && cur !== line.price.currency) return { cart, error: "currency" };
  const have = cart.items.find((x) => x.id === line.id);
  if (have) return { cart: { items: cart.items.map((x) => (x === have ? { ...x, qty: clampQty(x.qty + qty) } : x)) } };
  if (cart.items.length >= MAX_LINES) return { cart, error: "full" };
  return { cart: { items: [...cart.items, { id: line.id, name: clip(line.name, 120), qty: clampQty(qty), price: { amount: line.price.amount, currency: line.price.currency } }] } };
}

export const setLineQty = (cart: Cart, id: string, qty: unknown): Cart => ({ items: cart.items.map((x) => (x.id === id ? { ...x, qty: clampQty(qty) } : x)) });
export const removeLine = (cart: Cart, id: string): Cart => ({ items: cart.items.filter((x) => x.id !== id) });

export const cartCount = (c: Cart): number => c.items.reduce((n, x) => n + x.qty, 0);
export const cartCurrency = (c: Cart): string | null => c.items[0]?.price.currency ?? null;
/** The browser's own estimate (display only). The order total is the server's. */
export const estimate = (c: Cart): Money | null => (c.items.length ? { amount: c.items.reduce((n, x) => n + x.qty * x.price.amount, 0), currency: c.items[0].price.currency } : null);

/** The secure checkout's address for this cart: `?items=<id>:<qty>,...`. Ids and quantities only; that page reads names and prices itself. */
export const checkoutHref = (url: string, c: Cart): string => `${url}?items=${c.items.map((x) => `${x.id}:${x.qty}`).join(",")}`;

/** The first message for "order on chat": what the shopper wants, in words. At most 300 characters (the widget's limit). */
export function chatOrderPrompt(c: Cart): string {
  const lines = c.items.slice(0, 20).map((x) => `${x.qty} x ${clip(x.name, 40)}`);
  return lines.length ? clip(`Hi, I'd like to order: ${lines.join(", ")}`, 300) : "";
}

/** Why an "add to cart" was refused, in words for the shopper. */
export const ADD_FAILED: Record<AddFailure, string> = {
  currency: "A cart can only be paid in one currency. Check out or empty your cart first.",
  full: "Your cart is full (40 different items at most).",
  invalid: "That item cannot be added.",
};

// ---------------------------------------------------------------- storage
// Storage can be blocked (private modes, a strict browser setting): the cart then lives in memory for this page only, and nothing throws.
let memory: Cart | null = null;

export function loadCart(): Cart {
  try {
    const c = parseCart(localStorage.getItem(CART_KEY));
    memory = null;
    return c;
  } catch {
    return memory ?? emptyCart();
  }
}

/** Save and tell every part on this page (and, through the `storage` event, every other tab). */
export function saveCart(c: Cart): void {
  try {
    if (c.items.length) localStorage.setItem(CART_KEY, serializeCart(c));
    else localStorage.removeItem(CART_KEY);
    memory = null;
  } catch {
    memory = c;
  }
  document.dispatchEvent(new CustomEvent("luran:cart"));
}

export const clearCart = () => saveCart(emptyCart());

/**
 * The secure return page sends a buyer whose order is paid back with `?ordered=1`: empty the cart, then take the mark off the address,
 * so a reload or a kept link does not empty the next one.
 */
export function clearOrderedCart(): void {
  const url = new URL(location.href);
  if (url.searchParams.get("ordered") !== "1") return;
  clearCart();
  url.searchParams.delete("ordered");
  history.replaceState(history.state, "", url);
}

/** Run `fn` whenever the cart changes on this page or in another tab. The caller says when it is gone (`alive`), so no listener outlives its element. */
export function onCartChange(alive: () => boolean, fn: () => void): void {
  const run = () => (alive() ? fn() : (document.removeEventListener("luran:cart", run), window.removeEventListener("storage", onStorage)));
  const onStorage = (e: StorageEvent) => (e.key === CART_KEY || e.key === null ? run() : undefined);
  document.addEventListener("luran:cart", run);
  window.addEventListener("storage", onStorage);
}

/** What a product button calls: add one, save, tell the page. The message is for the shopper when it was refused. */
export function addToCart(item: { id: string; name: string; price: Money | null }): { ok: true } | { ok: false; message: string } {
  const r = addLine(loadCart(), item);
  if (r.error) return { ok: false, message: ADD_FAILED[r.error] };
  saveCart(r.cart);
  return { ok: true };
}
