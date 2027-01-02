/**
 * Server side of paying (docs/sop/site-checkout-part.md). Pure helpers used by the secure pages and the `/_luran/checkout/*` handlers.
 *
 *   POST /_luran/checkout (secure host)   src/secure/checkout.ts -> API `POST /public/sites/{host}/checkout`   -> { authorization_url, reference }
 *   GET and POST /_luran/checkout (secure host)   the page's figures: API `POST /public/sites/{host}/checkout/quote` (stores nothing)
 *   GET  /_luran/checkout/config   browser -> renderer -> API `GET  /public/sites/{host}/checkout/config`   -> { enabled, checkout_url? }
 *   GET  /_luran/checkout/status   browser -> renderer -> API `GET  /public/sites/{host}/checkout/return?reference=`   -> { order }
 *   GET  /_luran/order (secure host)   src/secure/order.ts -> API `POST /public/sites/{host}/orders/track` { token }   -> { order }
 *
 * The contract is docs/fe-integration-guide-site-payments.md of the API repo (branch feature/site-payments-backend). Nothing the API
 * answers reaches the browser unchecked: only documented codes pass, and the messages are the guide's own words or our copies of them.
 * No buyer data is ever logged here.
 */
import { clip } from "@/parts/logic";
import { isReference, ORDER_STATUSES, safeAccountUrl, safeCheckoutUrl, safePaystackUrl, type OrderStatus } from "@/parts/pay";

export type Reply = { status: number; body: unknown; retryAfter?: string };
const fail = (status: number, code: string, message: string, extra: Partial<Reply> & { details?: unknown } = {}): Reply => ({
  status,
  body: { error: { code, message, ...(extra.details ? { details: extra.details } : {}) } },
  ...(extra.retryAfter ? { retryAfter: extra.retryAfter } : {}),
});

export const UNAVAILABLE = "We could not start the payment just now. You have not been charged. Please try again in a minute.";

// ---------------------------------------------------------------- the idempotency key
/** The API's own alphabet and length for `Idempotency-Key`: 8 to 100 of `A-Za-z0-9-_.:`. */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9\-_.:]{8,100}$/;

// ---------------------------------------------------------------- what an order is made of
const OFFERING_ID = /^[A-Za-z0-9_-]{1,64}$/;
const str = (v: unknown, max: number) => (typeof v === "string" ? Array.from(v.trim()).slice(0, max).join("") : "");

/**
 * A cart and its buyer, cut down to the documented fields. Prices, totals, a tenant id or any other key are dropped, never forwarded. null when it
 * is not a cart at all; quantities and lengths are NOT repaired here beyond the type: the API owns those rules.
 */
export function cleanCheckoutRequest(body: unknown): { items: { offering_id: string; qty: number }[]; buyer: Record<string, string> } | null {
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (!b || !Array.isArray(b.items) || !b.buyer || typeof b.buyer !== "object" || Array.isArray(b.buyer)) return null;
  const items: { offering_id: string; qty: number }[] = [];
  for (const raw of b.items.slice(0, 41)) {
    // 41, not 40: the API refuses a cart over 40 lines with `too_many_items`, which needs the 41st to be seen
    const it = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
    if (!it || typeof it.offering_id !== "string" || !OFFERING_ID.test(it.offering_id) || typeof it.qty !== "number" || !Number.isInteger(it.qty)) return null;
    items.push({ offering_id: it.offering_id, qty: it.qty });
  }
  const by = b.buyer as Record<string, unknown>;
  const buyer: Record<string, string> = { name: str(by.name, 121), phone: str(by.phone, 41), email: str(by.email, 201) };
  const address = str(by.address, 501);
  const note = str(by.note, 501);
  if (address) buyer.address = address;
  if (note) buyer.note = note;
  return { items, buyer };
}

// ---------------------------------------------------------------- what the API answers, as the browser may see it
/**
 * What the buyer reads for each refusal: what happened and what to do next, in plain words (no codes, no jargon, a few short sentences,
 * under the 200 characters the checkout part shows). Codes and statuses are the API's contract and never change with the wording;
 * docs/sop/site-builder-naming-checkout.md in the API repo lists every code against its message.
 */
export const CHECKOUT_COPY = {
  invalid_quantity: "Each item needs a quantity from 1 to 50. Change the quantity in your cart and try again.",
  unknown_offering: "One of the items in your cart is no longer for sale. Remove it, or refresh the page, and try again.",
  offering_unavailable: "One of the items is not available right now. Remove it from your cart, or try again later.",
  offering_unavailable_named: (name: string) => `${name} is not available right now. Remove it from your cart, or try again later.`,
  mixed_currency: "The prices in your cart are not in the shop's currency, or are in two currencies. Empty the cart, add your items again and try once more.",
  currency_not_supported: "This shop cannot take payments in its currency online yet. Please contact the shop to order another way.",
  empty_cart: "Your cart is empty. Add an item first.",
  too_many_items: "Your cart has more than 40 different items. Remove some, and order the rest separately.",
  order_too_large: "This order is too large to pay for online. Please order a smaller amount or contact the shop.",
  not_purchasable: "One of the items cannot be paid for online. Please contact the shop to order it.",
  payments_test_mode: "This shop is not taking real payments yet. Please contact the shop to order.",
  payments_not_configured: "This shop has not connected a payment account yet, so it cannot take payments online. Please contact the shop to order.",
  payments_unavailable: "This shop's payment account is not working right now, so it cannot take payments. Please contact the shop to order.",
  payment_provider_refused: "The payment service did not accept this order. The total may be very small, or the shop's account may not take this currency. Please contact the shop.",
  payment_provider_unreachable: "We could not reach the payment service. You have not been charged. Please try again in a minute.",
  price_changed: "Your total changed. Check the new total, then pay. If you have already paid, do not pay again.",
  delivery_required: "Choose delivery or pickup, check the total, then pay.",
  unknown_delivery: "That delivery choice is no longer offered. Choose another, check the total, then pay.",
  delivery_unavailable: "This shop's delivery prices need updating. Please contact the shop to order.",
  /** What the code field says when the quote left the code out. */
  discount_error: "That code is not valid or has ended.",
  invalid_discount_code: "That code is not valid or has ended. Remove it or try another, then pay.",
  order_too_small: "This order is too small to pay for online. Add an item, or contact the shop.",
  quote_unavailable: "We could not work out your total just now. Please try again in a minute.",
  checkout_in_progress: "Your payment is still being set up. One moment.",
  rate_limited: "Too many attempts. Wait a minute, then try again.",
  checkout_busy: "You already have unpaid orders open. Finish paying for one, or try again in about ten minutes.",
  payload_too_large: "That is too much to send at once. Remove some items and try again.",
  shop_not_found: "This shop is not available.",
  idempotency_key_reused: "Your cart changed. Please try paying again.",
  invalid_idempotency_key: "We could not send that. Please try again.",
  sign_in_required: "This shop asks you to sign in before you order. Nothing was charged.",
  session_expired: "Your sign-in has ended, and nothing was charged. Sign in again to use your account.",
} as const;
const CART_RULES: Record<string, string> = {
  invalid_quantity: CHECKOUT_COPY.invalid_quantity,
  unknown_offering: CHECKOUT_COPY.unknown_offering,
  mixed_currency: CHECKOUT_COPY.mixed_currency,
  currency_not_supported: CHECKOUT_COPY.currency_not_supported,
  empty_cart: CHECKOUT_COPY.empty_cart,
  too_many_items: CHECKOUT_COPY.too_many_items,
  order_too_large: CHECKOUT_COPY.order_too_large,
  not_purchasable: CHECKOUT_COPY.not_purchasable,
  delivery_required: CHECKOUT_COPY.delivery_required,
  unknown_delivery: CHECKOUT_COPY.unknown_delivery,
  invalid_discount_code: CHECKOUT_COPY.invalid_discount_code,
  order_too_small: CHECKOUT_COPY.order_too_small,
};
/** Refusals about the cart itself: no form can put them right. */
export const CART_PROBLEMS: ReadonlySet<string> = new Set(["invalid_quantity", "unknown_offering", "offering_unavailable", "mixed_currency", "currency_not_supported", "empty_cart", "too_many_items", "order_too_large", "not_purchasable"]);
const FIELDS = new Set(["name", "phone", "email", "address", "note"]);
const FIELD_CODES = new Set(["required", "invalid", "too_long"]);

/** `POST checkout` answer -> reply. Anything undocumented is a plain 502 "try again", so a stack trace or another shop's data cannot get through. */
const UNAVAILABLE_TAIL = " is not available right now.";
/** The item name inside the API's "<name> is not available right now." sentence; null for any other shape. A name, never a sentence. */
export function unavailableName(message: unknown): string | null {
  if (typeof message !== "string" || !message.endsWith(UNAVAILABLE_TAIL)) return null;
  const name = message.slice(0, -UNAVAILABLE_TAIL.length).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return name && name.length <= 120 ? name : null;
}

export function mapCheckoutCreate(status: number, body: unknown, retryAfter: string | null): Reply {
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const err = (o.error && typeof o.error === "object" ? o.error : {}) as Record<string, unknown>;
  const code = typeof err.code === "string" ? err.code : "";
  const details = (err.details && typeof err.details === "object" ? err.details : {}) as Record<string, unknown>;

  if (status === 201) {
    const url = safePaystackUrl(o.authorization_url);
    // The browser is told to navigate to this URL, so it must be Paystack's and nobody else's, whatever the API said.
    if (!url || !isReference(o.reference)) return fail(502, "checkout_unavailable", UNAVAILABLE);
    return { status: 201, body: { authorization_url: url, reference: o.reference } };
  }
  if (status === 422) {
    if (code === "validation_failed") {
      const f = (details.fields && typeof details.fields === "object" ? details.fields : {}) as Record<string, unknown>;
      const fields: Record<string, string> = {};
      for (const [k, v] of Object.entries(f)) if (FIELDS.has(k) && typeof v === "string" && FIELD_CODES.has(v)) fields[k] = v;
      return fail(422, "validation_failed", "Please check the highlighted fields.", { details: { fields } });
    }
    if (code === "offering_unavailable") {
      // The API names the item ("Birthday cake is not available right now."). Only that name is taken from it; the sentence is ours.
      const name = unavailableName(err.message);
      return fail(422, "offering_unavailable", name ? CHECKOUT_COPY.offering_unavailable_named(name) : CHECKOUT_COPY.offering_unavailable);
    }
    if (CART_RULES[code]) return fail(422, code, CART_RULES[code]);
    // The key belongs to the checkout page, which renders its form again with a fresh one (src/secure/checkout.ts).
    if (code === "idempotency_key_reused") return fail(422, code, CHECKOUT_COPY.idempotency_key_reused);
    if (code === "invalid_idempotency_key") return fail(422, code, CHECKOUT_COPY.invalid_idempotency_key);
  }
  // Only these two: any other 401 is our own key being refused, which is not the buyer's business.
  if (status === 401 && (code === "sign_in_required" || code === "session_expired")) return fail(401, code, CHECKOUT_COPY[code]);
  if (status === 409 && code === "checkout_in_progress") {
    // The first request is still talking to Paystack: the checkout page waits this long, then sends the same request again.
    const secs = Math.max(1, Math.min(10, Number(retryAfter) || 2));
    return fail(409, "checkout_in_progress", CHECKOUT_COPY.checkout_in_progress, { retryAfter: String(secs), details: { retryAfterSeconds: secs } });
  }
  // The total or currency the checkout page showed (`expected_total_minor`, `expected_currency`) is not what the API would charge: nothing was started.
  if (status === 409 && code === "price_changed") return fail(409, "price_changed", CHECKOUT_COPY.price_changed);
  if (status === 409 && code === "payments_test_mode") return fail(409, "payments_test_mode", CHECKOUT_COPY.payments_test_mode);
  if (status === 409 && code === "payments_not_configured") return fail(409, "payments_not_configured", CHECKOUT_COPY.payments_not_configured);
  if (status === 409 && code === "delivery_unavailable") return fail(409, "delivery_unavailable", CHECKOUT_COPY.delivery_unavailable);
  if (status === 404 && code === "site_not_found") return fail(404, "shop_not_found", CHECKOUT_COPY.shop_not_found);
  if (status === 429 && (code === "rate_limited" || code === "checkout_busy")) {
    const secs = Math.max(1, Math.min(3600, Number(retryAfter) || Number(details.retryAfterSeconds) || (code === "checkout_busy" ? 600 : 60)));
    return fail(429, code, code === "checkout_busy" ? CHECKOUT_COPY.checkout_busy : CHECKOUT_COPY.rate_limited, { retryAfter: String(secs), details: { retryAfterSeconds: secs } });
  }
  if (status === 502 && code === "payment_provider_error") {
    // `details.reason` says whether Paystack understood the order and said no (retrying cannot help) or could not be reached (retrying can).
    // An older API sends no reason: that is the "try again" wording.
    return fail(502, "payment_provider_error", details.reason === "refused" ? CHECKOUT_COPY.payment_provider_refused : CHECKOUT_COPY.payment_provider_unreachable);
  }
  if (status === 503 && code === "payments_unavailable") return fail(503, "payments_unavailable", CHECKOUT_COPY.payments_unavailable);
  if (status === 413) return fail(413, "payload_too_large", CHECKOUT_COPY.payload_too_large);
  return fail(502, "checkout_unavailable", UNAVAILABLE);
}

// ---------------------------------------------------------------- the quote
/** A zone's id as the API makes it, and what a code can be (stored upper-case). Nothing of another shape is sent. */
export const DELIVERY_CHOICE = /^[A-Za-z0-9_-]{1,64}$/;
export const DISCOUNT_CODE = /^[A-Z0-9-]{3,24}$/;

export type Quote = {
  currency: string;
  items_minor: number;
  discount_minor: number;
  delivery_minor: number;
  total_minor: number;
  lines: { name: string; qty: number; unit_amount_minor: number; line_amount_minor: number }[];
  delivery_options: { id: string; name: string; fee_minor: number }[];
  pickup_enabled: boolean;
  /** The shop has delivery set up that it cannot offer now, and no pickup: no order can be taken. */
  delivery_unavailable: boolean;
  delivery: string | null;
  discount: string | null;
  /** The API left the code out; the words shown are ours. */
  discount_error: boolean;
};

const amount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const record = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;

/** A quote that is whole, or null: a page never shows half the figures of an order. */
function readQuote(body: unknown): Quote | null {
  const o = record(body);
  const { currency, items_minor, discount_minor, delivery_minor, total_minor, delivery, discount, discount_error } = o;
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return null;
  if (!amount(items_minor) || !amount(discount_minor) || !amount(delivery_minor) || !amount(total_minor)) return null;
  if (!Array.isArray(o.lines) || !o.lines.length || o.lines.length > 40) return null;
  if (!Array.isArray(o.delivery_options) || o.delivery_options.length > 20 || typeof o.pickup_enabled !== "boolean") return null;
  const lines: Quote["lines"] = [];
  for (const raw of o.lines) {
    const i = record(raw);
    if (typeof i.name !== "string" || !amount(i.qty) || !amount(i.unit_amount_minor) || !amount(i.line_amount_minor)) return null;
    lines.push({ name: clip(i.name, 120), qty: i.qty, unit_amount_minor: i.unit_amount_minor, line_amount_minor: i.line_amount_minor });
  }
  const delivery_options: Quote["delivery_options"] = [];
  for (const raw of o.delivery_options) {
    const z = record(raw);
    if (typeof z.id !== "string" || !DELIVERY_CHOICE.test(z.id) || z.id === "pickup" || typeof z.name !== "string" || !amount(z.fee_minor)) return null;
    delivery_options.push({ id: z.id, name: clip(z.name, 60), fee_minor: z.fee_minor });
  }
  return {
    currency,
    items_minor,
    discount_minor,
    delivery_minor,
    total_minor,
    lines,
    delivery_options,
    pickup_enabled: o.pickup_enabled,
    delivery_unavailable: o.delivery_unavailable === true,
    delivery: typeof delivery === "string" && DELIVERY_CHOICE.test(delivery) ? delivery : null,
    discount: typeof discount === "string" && DISCOUNT_CODE.test(discount) ? discount : null,
    discount_error: typeof discount_error === "string" && discount_error !== "",
  };
}

/** `POST checkout/quote` answer -> reply: `{ quote }`, or the refusal in the same words as `POST checkout`. */
export function mapCheckoutQuote(status: number, body: unknown, retryAfter: string | null): Reply {
  if (status === 200) {
    const quote = readQuote(body);
    if (quote) return { status: 200, body: { quote } };
  }
  const refused = mapCheckoutCreate(status === 200 || status === 201 ? 502 : status, body, retryAfter);
  const code = (refused.body as { error: { code: string } }).error.code;
  // What is not a documented refusal is said in the quote's words: no payment was being started.
  if (code === "checkout_unavailable" || code === "validation_failed") return fail(502, "quote_unavailable", CHECKOUT_COPY.quote_unavailable);
  return refused;
}

/** `GET checkout/return` answer -> reply. Only the fields the return page shows; the buyer's name, and anything else, is dropped here. */
export function mapCheckoutReturn(status: number, body: unknown, retryAfter: string | null): Reply {
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (status === 200) {
    const order = (o.order && typeof o.order === "object" ? o.order : null) as Record<string, unknown> | null;
    const items = Array.isArray(order?.items) ? (order!.items as unknown[]).slice(0, 40) : null;
    if (
      !order ||
      !items ||
      typeof order.reference !== "string" ||
      !isReference(order.reference) ||
      !(ORDER_STATUSES as readonly unknown[]).includes(order.status) ||
      typeof order.currency !== "string" ||
      !/^[A-Z]{3}$/.test(order.currency) ||
      !Number.isSafeInteger(order.amount_minor)
    )
      return fail(502, "status_unavailable", "We could not check your order just now.");
    const lines: { name: string; qty: number; unit_amount_minor: number; line_amount_minor: number }[] = [];
    for (const raw of items) {
      const i = (raw ?? {}) as Record<string, unknown>;
      if (typeof i.name === "string" && Number.isSafeInteger(i.qty) && Number.isSafeInteger(i.unit_amount_minor) && Number.isSafeInteger(i.line_amount_minor))
        lines.push({ name: clip(i.name, 120), qty: i.qty as number, unit_amount_minor: i.unit_amount_minor as number, line_amount_minor: i.line_amount_minor as number });
    }
    // What was taken off and added, when there was anything: the page shows them beside the total and computes nothing from them.
    const extras = {
      ...(amount(order.discount_minor) && order.discount_minor > 0 ? { discount_minor: order.discount_minor } : {}),
      ...(typeof order.delivery_name === "string" && order.delivery_name && amount(order.delivery_fee_minor) ? { delivery_name: clip(order.delivery_name, 60), delivery_fee_minor: order.delivery_fee_minor } : {}),
    };
    return {
      status: 200,
      body: { order: { reference: order.reference, status: order.status, currency: order.currency, amount_minor: order.amount_minor, items: lines, ...extras, paid_at: typeof order.paid_at === "string" ? clip(order.paid_at, 40) : null } },
    };
  }
  if (status === 404) return fail(404, "order_not_found", "No order with that reference.");
  if (status === 429) return fail(429, "rate_limited", "Too many checks. Please wait a moment.", { retryAfter: String(Math.max(1, Math.min(300, Number(retryAfter) || 5))) });
  return fail(502, "status_unavailable", "We could not check your order just now.");
}

// ---------------------------------------------------------------- the tracking page's order
export const ORDER_STAGES = ["received", "packed", "shipped", "delivered", "cancelled"] as const;
export type OrderStage = (typeof ORDER_STAGES)[number];
export type TrackedOrder = {
  reference: string;
  status: OrderStatus;
  stage: OrderStage | null;
  stage_updated_at: string | null;
  paid_at: string | null;
  currency: string;
  amount_minor: number;
  discount_minor?: number;
  delivery_name?: string;
  delivery_fee_minor?: number;
  items: { name: string; qty: number; unit_amount_minor: number; line_amount_minor: number }[];
};

/**
 * `POST orders/track` answer -> reply. The order is read as the return page reads it (so nothing of a buyer passes), plus its stage.
 * A link is "not valid" only when the API says so in its own codes: any other 404 (an API without the endpoint) is "try again".
 */
export function mapOrderTrack(status: number, body: unknown, retryAfter: string | null): Reply {
  const o = record(body);
  if (status === 200) {
    const read = mapCheckoutReturn(200, body, null);
    const sent = record(o.order);
    const stage = sent.stage ?? null;
    if (read.status === 200 && (stage === null || (ORDER_STAGES as readonly unknown[]).includes(stage))) {
      const { order } = read.body as { order: object };
      return { status: 200, body: { order: { ...order, stage, stage_updated_at: typeof sent.stage_updated_at === "string" ? clip(sent.stage_updated_at, 40) : null } } };
    }
  }
  const code = record(o.error).code;
  if (status === 404 && (code === "order_not_found" || code === "site_not_found")) return fail(404, "order_not_found", "This link is no longer valid.");
  if (status === 429) return fail(429, "rate_limited", "Too many checks. Please wait a moment.", { retryAfter: String(Math.max(1, Math.min(300, Number(retryAfter) || 60))) });
  return fail(502, "status_unavailable", "We could not check your order just now.");
}

/**
 * `GET checkout/config` answer -> reply: `{ enabled }` and, for a shop that can sell, `checkout_url`, passed on only when it is a secure
 * address (`safeCheckoutUrl`); without one the cart has nowhere to go, so checkout is off. `account_url` (a shop with buyer sign-in) is
 * passed on the same way. The API's `currency` and `mode_ok` are not needed by any part and are not passed on.
 */
export function mapCheckoutConfig(status: number, body: unknown, retryAfter: string | null): Reply {
  const o = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const code = ((o.error && typeof o.error === "object" ? (o.error as Record<string, unknown>).code : "") ?? "") as unknown;
  if (status === 200 && typeof o.enabled === "boolean") {
    const url = o.enabled ? safeCheckoutUrl(o.checkout_url) : null;
    const account = url ? safeAccountUrl(o.account_url) : null;
    return { status: 200, body: url ? { enabled: true, checkout_url: url, ...(account ? { account_url: account } : {}) } : { enabled: false } };
  }
  if (status === 404 && code === "site_not_found") return fail(404, "shop_not_found", "This shop is not available.");
  if (status === 429) {
    const secs = Math.max(1, Math.min(3600, Number(retryAfter) || 60));
    return fail(429, "rate_limited", "Too many attempts. Try again in a minute.", { retryAfter: String(secs) });
  }
  return fail(502, "config_unavailable", "We could not check this shop just now.");
}
