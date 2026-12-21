/**
 * The pure rules of paying: what the buyer may type, what is sent, where the browser may be sent next, how the return page polls.
 * No DOM and no network here, so each rule is unit-tested in Node (src/parts/pay.test.ts). The contract is
 * docs/fe-integration-guide-site-payments.md of the API repo.
 */
import { clip } from "./logic";
import type { Cart } from "./cart";

// ---------------------------------------------------------------- the buyer
export type Buyer = { name: string; phone: string; email: string; address: string; note: string };
export type BuyerField = keyof Buyer;
export const BUYER_FIELDS: readonly BuyerField[] = ["name", "phone", "email", "address", "note"];
const MAX = { name: 120, phone: 40, email: 200, address: 500, note: 500 } as const;

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const PHONE_CHARS = /^[+0-9 ()\-.]+$/;

/** What the buyer sees under a field. Plain words, no codes. */
export const FIELD_ERRORS = {
  name: { required: "Enter your name.", too_long: "That name is too long." },
  phone: { required: "Enter a phone number.", invalid: "Enter a phone number with 7 to 15 digits.", too_long: "That phone number is too long." },
  email: { required: "Enter your email address. Paystack sends your receipt there.", invalid: "Enter a valid email address.", too_long: "That email address is too long." },
  address: { too_long: "That is too long (500 characters at most)." },
  note: { too_long: "That is too long (500 characters at most)." },
} as const;

/** Check what the buyer typed before anything is sent. The server checks again; this only saves a round trip and says it kindly. */
export function validateBuyer(input: Partial<Record<BuyerField, string>>): { ok: true; buyer: Buyer } | { ok: false; errors: Partial<Record<BuyerField, string>> } {
  const v = (k: BuyerField) => (typeof input[k] === "string" ? input[k]!.trim() : "");
  const buyer: Buyer = { name: v("name"), phone: v("phone"), email: v("email"), address: v("address"), note: v("note") };
  const errors: Partial<Record<BuyerField, string>> = {};
  const len = (s: string) => Array.from(s).length;
  if (!buyer.name) errors.name = FIELD_ERRORS.name.required;
  else if (len(buyer.name) > MAX.name) errors.name = FIELD_ERRORS.name.too_long;
  const digits = buyer.phone.replace(/\D/g, "");
  if (!buyer.phone) errors.phone = FIELD_ERRORS.phone.required;
  else if (len(buyer.phone) > MAX.phone) errors.phone = FIELD_ERRORS.phone.too_long;
  else if (!PHONE_CHARS.test(buyer.phone) || digits.length < 7 || digits.length > 15) errors.phone = FIELD_ERRORS.phone.invalid;
  if (!buyer.email) errors.email = FIELD_ERRORS.email.required;
  else if (len(buyer.email) > MAX.email) errors.email = FIELD_ERRORS.email.too_long;
  else if (!EMAIL.test(buyer.email)) errors.email = FIELD_ERRORS.email.invalid;
  if (len(buyer.address) > MAX.address) errors.address = FIELD_ERRORS.address.too_long;
  if (len(buyer.note) > MAX.note) errors.note = FIELD_ERRORS.note.too_long;
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, buyer };
}

/** The server's per-field answer (`required`, `invalid`, `too_long`) as the text under that field; unknown answers become a general line. */
export function serverFieldError(field: BuyerField, code: string): string {
  const table = FIELD_ERRORS[field] as Record<string, string>;
  return table[code] ?? "Please check this.";
}

/** The body of `POST /_luran/checkout`: only offering ids, quantities and the buyer. Prices never leave the browser. */
export function checkoutBody(cart: Cart, buyer: Buyer) {
  return {
    items: cart.items.map((x) => ({ offering_id: x.id, qty: x.qty })),
    buyer: { name: buyer.name, phone: buyer.phone, email: buyer.email, ...(buyer.address ? { address: buyer.address } : {}), ...(buyer.note ? { note: buyer.note } : {}) },
  };
}

// ---------------------------------------------------------------- the redirect
const PAYSTACK_HOST = "checkout.paystack.com";

/**
 * The URL the browser may be sent to for payment, or null. Exactly `https://checkout.paystack.com/...`: not http, not another host
 * (a look-alike, a subdomain of one, a host with the real name in its user-info or path), no credentials, no port, no `javascript:`.
 * The renderer's route checks it and the browser checks it again before navigating, so neither trusts the other.
 */
export function safePaystackUrl(u: unknown): string | null {
  if (typeof u !== "string" || u.length === 0 || u.length > 500 || /[\s\u0000-\u001f]/.test(u)) return null;
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== PAYSTACK_HOST || url.host !== PAYSTACK_HOST) return null;
  // Anything between the scheme and the host (user info) makes the rebuilt address differ from the parsed one.
  if (`${url.origin}${url.pathname}${url.search}${url.hash}` !== url.href) return null;
  return url.href;
}

/** The order reference Paystack and the API use: `lo-` and hex today; anything outside this alphabet is not one. */
export const isReference = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9_-]{6,80}$/.test(s);

// ---------------------------------------------------------------- what the server may say back
/** A message from the server's error body, trimmed; never longer than a sentence or two. Shown with textContent only. */
export const serverMessage = (body: unknown, fallback: string): string => {
  const m = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof m === "string" && m.trim() ? clip(m, 200) : fallback;
};

export const CHECKOUT_FAILED = "We could not start the payment just now. Please try again in a minute.";
export const NETWORK_FAILED = "We could not reach the shop. Check your connection and try again. Your cart is still here.";

// ---------------------------------------------------------------- the return page
export type OrderStatus = "pending" | "paid" | "failed" | "expired" | "mismatch";
export const ORDER_STATUSES: readonly OrderStatus[] = ["pending", "paid", "failed", "expired", "mismatch"];
export const isTerminal = (s: OrderStatus) => s !== "pending";

/** The headline and the line under it for each state (guide section 5). `mismatch` never says "paid". */
export const RETURN_COPY: Record<OrderStatus | "timeout" | "missing", { title: string; body: string }> = {
  pending: { title: "Confirming your payment", body: "Please wait a moment. This page updates by itself." },
  paid: { title: "Payment received", body: "Thank you. The shop has your order." },
  failed: { title: "The payment did not go through", body: "Your cart is still saved, so you can try again." },
  expired: { title: "This payment window has closed", body: "If you were charged, contact the shop and give them the reference below." },
  mismatch: { title: "We need to check your payment", body: "We received your payment but need to check it. The shop will contact you." },
  timeout: { title: "Still waiting for confirmation", body: "We are still waiting for confirmation from your bank. If you were charged, the shop will see your payment once it is confirmed." },
  missing: { title: "We could not find that order", body: "Check the link you were sent. If you were charged, contact the shop." },
};

export const POLL_INTERVAL_MS = 3000;
export const POLL_MAX_MS = 120_000;

export type FetchResult = { kind: "order"; order: ReturnOrder } | { kind: "missing" } | { kind: "error" };
export type ReturnOrder = { reference: string; status: OrderStatus; currency: string; amountMinor: number; items: { name: string; qty: number; lineAmountMinor: number }[]; paidAt: string | null };
export type PollDeps = {
  fetchOrder: () => Promise<FetchResult>;
  onUpdate: (r: FetchResult) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Return true once the page is gone or the shopper pressed "stop": nothing more is asked. */
  cancelled: () => boolean;
};

/**
 * Ask until the order settles, `POLL_INTERVAL_MS` apart, for at most `POLL_MAX_MS`. Stops on `paid`, `failed`, `expired`, `mismatch` and
 * on an unknown order; a failed call (network, 5xx, 429) is not final, it just waits for the next turn. Returns why it stopped.
 */
export async function pollOrder(d: PollDeps, intervalMs = POLL_INTERVAL_MS, maxMs = POLL_MAX_MS): Promise<"settled" | "missing" | "timeout" | "cancelled"> {
  const start = d.now();
  for (;;) {
    if (d.cancelled()) return "cancelled";
    const r = await d.fetchOrder();
    if (d.cancelled()) return "cancelled";
    d.onUpdate(r);
    if (r.kind === "missing") return "missing";
    if (r.kind === "order" && isTerminal(r.order.status)) return "settled";
    if (d.now() - start + intervalMs > maxMs) return "timeout";
    await d.sleep(intervalMs);
  }
}
