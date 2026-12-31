/**
 * Checkout on the secure address: a plain HTML form, no script. THE MONEY PATH.
 *   - the cart arrives as ids and quantities only; every name and price shown comes from the site's catalogue, and the API prices the order
 *   - a post needs the token of this browser's `__Host-` cookie in the form, and must not say it came from anywhere else (./csrf.ts)
 *   - one rendered form sends one order: its key, bound to what was typed, makes a double click or a replay return the same payment
 *   - nobody is sent to pay a total they were not shown: the form carries it, only to be COMPARED (here, and by the API), never used
 *   - a buyer's details go to the API in the request body and back into this form, never into an address or a log
 */
import { createHash, randomUUID } from "node:crypto";
import type { BoundOffering } from "@/api/schema";
import { CHECKOUT_COPY, cleanCheckoutRequest, IDEMPOTENCY_KEY, UNAVAILABLE, type Reply } from "@/api/checkout";
import { sendCheckout, visitor, type CheckoutOrder } from "@/api/checkout-handlers";
import { readCapped } from "@/api/forms";
import { formatPrice } from "@/parts/logic";
import { BUYER_FIELDS, requestSignature, safePaystackUrl, serverFieldError, validateBuyer, type BuyerField } from "@/parts/pay";
import { csrfCookie, csrfMatches, newCsrfToken, sameSecureOrigin } from "./csrf";
import { secureHeaders } from "./headers";
import { esc } from "./page";
import { findShop, htmlResponse, notFound } from "./respond";
import { defaultTheme, freshOfferings, type SecureShop, type ShopTheme } from "./theme";

const MAX_BYTES = 16 * 1024;
const MAX_LINES = 40;
const MAX_QTY = 50;
const MAX_ITEMS_CHARS = 4000; // 40 entries of the longest id fit well inside
const ENTRY = /^([A-Za-z0-9_-]{1,64}):([1-9]|[1-4][0-9]|50)$/;
// Each try counts against the API's 6 a minute for this visitor: two long waits, so a double click leaves some for a real retry.
const BUSY_WAITS_MS = [3000, 7000];

const UNREADABLE = "We could not read your cart. Go back to the shop and try again.";
/** A post whose token does not match: an old form, or a browser that did not keep the cookie. */
const STALE = "We could not check this form, so nothing was sent and you have not been charged. Allow cookies for this page, check your details, then press Pay now again.";
const REFUSED = "We could not accept that, and nothing was charged. Open the checkout again from the shop.";
const CHECK_FIELDS = "Please check the highlighted fields.";
const PRESS_AGAIN = "Press Pay now again in a few seconds."; // nothing here updates by itself
/** The API says the price changed and there is no newer catalogue to show it from yet. */
const PRICE_WAIT = "The price of something in your cart changed, and nothing was charged. Wait a minute, then press Pay now again to see the new total. If you have already paid, do not pay again.";

// ---------------------------------------------------------------- the cart

type Line = { offering: BoundOffering; qty: number; lineMinor: number; unitMinor: number };
type Cart = { lines: Line[]; currency: string; totalMinor: number; items: { offering_id: string; qty: number }[] };

/** `<id>:<qty>,...` against THIS site's catalogue. Anything else, and anything it cannot sell, is a sentence for the buyer. */
function readCart(values: string[], offerings: BoundOffering[]): Cart | { problem: string } {
  const raw = values[0] ?? "";
  if (values.length > 1 || raw.length > MAX_ITEMS_CHARS) return { problem: UNREADABLE };
  if (!raw) return { problem: CHECKOUT_COPY.empty_cart };
  const entries = raw.split(",");
  if (entries.length > MAX_LINES) return { problem: CHECKOUT_COPY.too_many_items };
  const wanted = new Map<string, number>();
  for (const entry of entries) {
    const m = ENTRY.exec(entry);
    if (!m) return { problem: UNREADABLE };
    wanted.set(m[1], (wanted.get(m[1]) ?? 0) + Number(m[2]));
  }
  const lines: Line[] = [];
  for (const [id, qty] of wanted) {
    if (qty > MAX_QTY) return { problem: CHECKOUT_COPY.invalid_quantity };
    const offering = offerings.find((o) => o.id === id);
    if (!offering) return { problem: CHECKOUT_COPY.unknown_offering };
    if (!offering.available) return { problem: CHECKOUT_COPY.offering_unavailable_named(offering.name) };
    if (!offering.price || offering.price.amount <= 0) return { problem: CHECKOUT_COPY.not_purchasable };
    const unitMinor = Math.round(offering.price.amount * 100);
    lines.push({ offering, qty, unitMinor, lineMinor: unitMinor * qty });
  }
  const currencies = new Set(lines.map((l) => l.offering.price!.currency));
  if (currencies.size !== 1) return { problem: CHECKOUT_COPY.mixed_currency };
  return { lines, currency: [...currencies][0], totalMinor: lines.reduce((n, l) => n + l.lineMinor, 0), items: lines.map((l) => ({ offering_id: l.offering.id, qty: l.qty })) };
}

// ---------------------------------------------------------------- the page

type Values = Record<BuyerField, string>;
const EMPTY: Values = { name: "", phone: "", email: "", address: "", note: "" };

const FIELD: Record<BuyerField, { label: string; max: number; input?: string }> = {
  name: { label: "Your name", max: 120, input: `type="text" autocomplete="name" required` },
  phone: { label: "Phone number", max: 30, input: `type="tel" autocomplete="tel" inputmode="tel" required` },
  email: { label: "Email address", max: 254, input: `type="email" autocomplete="email" required` },
  address: { label: "Delivery address (optional)", max: 500 },
  note: { label: "Note for the shop (optional)", max: 500 },
};

function field(name: BuyerField, value: string, error: string | undefined): string {
  const f = FIELD[name];
  const attrs = `id="f-${name}" name="${name}" maxlength="${f.max}"${error ? ` aria-invalid="true" aria-describedby="e-${name}"` : ""}`;
  // The newline after <textarea> is dropped by the parser; without it, one that starts the value would be.
  const control = f.input ? `<input ${attrs} ${f.input} value="${esc(value)}">` : `<textarea ${attrs} autocomplete="${name === "address" ? "street-address" : "off"}">\n${esc(value)}</textarea>`;
  return `<label class="field" for="f-${name}"><span>${f.label}</span>${control}${error ? `<small class="error" id="e-${name}">${esc(error)}</small>` : ""}</label>`;
}

const backLink = (theme: ShopTheme) => `<p><a href="${esc(theme.home)}">Back to the shop</a></p>`;

/** A page with one thing to say and the way back. */
const message = (theme: ShopTheme, status: number, title: string, text: string) =>
  htmlResponse(theme, status, { title, body: `<h1>${esc(title)}</h1><p class="notice" role="alert">${esc(text)}</p>${backLink(theme)}` });

type Form = { cart: Cart; values: Values; errors?: Partial<Values>; notice?: string; key: string; retryAfter?: string };

/** The cart, the buyer's form and a fresh token for it, set in the cookie of the same answer. */
function formPage(theme: ShopTheme, status: number, form: Form): Response {
  const { cart, values, errors = {} } = form;
  const money = (minor: number) => esc(formatPrice({ amount: minor / 100, currency: cart.currency }, "en"));
  const rows = cart.lines.map((l) => `<tr><td>${l.qty} x ${esc(l.offering.name)}<br><span class="muted">${money(l.unitMinor)} each</span></td><td>${money(l.lineMinor)}</td></tr>`).join("");
  const token = newCsrfToken();
  const hidden = [["items", cart.items.map((i) => `${i.offering_id}:${i.qty}`).join(",")], ["total", String(cart.totalMinor)], ["currency", cart.currency], ["csrf", token], ["key", form.key]].map(([n, v]) => `<input type="hidden" name="${n}" value="${esc(v)}">`).join("\n");
  const body = `<h1>Checkout</h1>
${form.notice ? `<p class="notice error" role="alert">${esc(form.notice)}</p>` : ""}
<div class="card">
<table class="lines"><tbody>${rows}<tr class="total"><td>Total</td><td>${money(cart.totalMinor)}</td></tr></tbody></table>
<p class="muted">The shop confirms the final price when you pay.</p>
${backLink(theme)}
</div>
<form method="post" action="/_luran/checkout">
${hidden}
${BUYER_FIELDS.map((f) => field(f, values[f], errors[f])).join("\n")}
<p class="muted">You pay the shop directly, on Paystack's secure page. We never see your card details.</p>
<button class="button" type="submit">Pay now</button>
</form>`;
  return htmlResponse(theme, status, { title: "Checkout", body }, { "set-cookie": csrfCookie(token), ...(form.retryAfter ? { "retry-after": form.retryAfter } : {}) });
}

const closed = (theme: ShopTheme) => message(theme, 503, "Checkout", "This shop is not taking orders right now. Please try again later.");
const cartProblem = (theme: ShopTheme, problem: string) => message(theme, 422, "Your cart", problem);

/** The shop that can sell on this host right now, or the answer to give instead. */
async function sellingShop(rawHost: string): Promise<Response | { host: string; shop: SecureShop; theme: ShopTheme; offerings: BoundOffering[] }> {
  const found = await findShop(rawHost);
  if (found === "not_found") return notFound();
  if (found === "unavailable") return htmlResponse(defaultTheme(""), 503, { title: "Checkout", body: `<h1>We could not load this shop</h1><p>Please try again in a minute.</p>` });
  const { host, shop } = found;
  // Only a published bundle site takes payments.
  if (shop.state !== "published" || !shop.bundle) return closed(shop.theme);
  return { host, shop, theme: shop.theme, offerings: shop.bundle.bound.offerings };
}

// ---------------------------------------------------------------- GET

export async function showCheckout(req: Request, rawHost: string): Promise<Response> {
  const at = await sellingShop(rawHost);
  if (at instanceof Response) return at;
  const cart = readCart(new URL(req.url).searchParams.getAll("items"), at.offerings);
  if ("problem" in cart) return cartProblem(at.theme, cart.problem);
  return formPage(at.theme, 200, { cart, values: EMPTY, key: randomUUID() });
}

// ---------------------------------------------------------------- POST

const errorOf = (reply: Reply) => (reply.body as { error?: { code?: string; message?: string; details?: { fields?: Record<string, string> } } }).error ?? {};

/**
 * The key sent to the API: this rendered form AND exactly what it now says, price included. A double click or a replay repeats it,
 * so the API answers with the same payment; a changed address after "back", or a changed price, is a new order (the API compares
 * only the items).
 */
const orderKey = (formKey: string, order: CheckoutOrder) =>
  createHash("sha256").update(`${formKey}\n${requestSignature(order)}\n${order.expected_currency} ${order.expected_total_minor}`).digest("base64url");

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** `drop`: forget the cached catalogue of a public host. */
type Deps = { sleep?: (ms: number) => Promise<void>; drop?: (publicHost: string) => void };

export async function submitCheckout(req: Request, rawHost: string, { sleep = wait, drop }: Deps = {}): Promise<Response> {
  const at = await sellingShop(rawHost);
  if (at instanceof Response) return at;
  const { host, theme } = at;
  if (!sameSecureOrigin(req.headers, host)) return message(theme, 403, "Checkout", REFUSED);
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) return message(theme, 415, "Checkout", REFUSED);
  const text = await readCapped(req, MAX_BYTES);
  if (text === null) return message(theme, 413, "Checkout", CHECKOUT_COPY.payload_too_large);

  const sent = new URLSearchParams(text);
  const cart = readCart(sent.getAll("items"), at.offerings);
  if ("problem" in cart) return cartProblem(theme, cart.problem);
  const values = Object.fromEntries(BUYER_FIELDS.map((f) => [f, (sent.get(f) ?? "").replace(/\r\n?/g, "\n").trim()])) as Values;
  const given = sent.get("key") ?? "";
  const key = IDEMPOTENCY_KEY.test(given) ? given : randomUUID();
  // What the buyer was shown, against what the catalogue says now. Compared as text: the posted value is never read as a price.
  const repriced = sent.get("total") !== String(cart.totalMinor) || sent.get("currency") !== cart.currency;

  if (!csrfMatches(req.headers.get("cookie"), sent.get("csrf"))) {
    // What was typed comes back only when the browser says this post was our own page's: a form made elsewhere must not fill ours.
    const ours = req.headers.get("sec-fetch-site") === "same-origin" || req.headers.get("origin") === `https://${host}`;
    return formPage(theme, 403, { cart, values: ours ? values : EMPTY, notice: repriced ? `${STALE} ${CHECKOUT_COPY.price_changed}` : STALE, key });
  }

  const again = (status: number, extra: Partial<Form>) => formPage(theme, status, { cart, values, key, ...extra });
  const checked = validateBuyer(values);
  if (repriced) return again(409, { errors: checked.ok ? undefined : checked.errors, notice: CHECKOUT_COPY.price_changed });
  if (!checked.ok) return again(422, { errors: checked.errors, notice: CHECK_FIELDS });
  const who = visitor(req, host, "create");
  if ("stop" in who) return again(who.stop.status, { notice: errorOf(who.stop).message, retryAfter: who.stop.retryAfter });

  const order: CheckoutOrder = { ...cleanCheckoutRequest({ items: cart.items, buyer: checked.buyer })!, expected_total_minor: cart.totalMinor, expected_currency: cart.currency };
  const send = () => sendCheckout(host, who.ip, order, orderKey(key, order));
  let reply = await send();
  // A double click: the browser shows the answer to the second request, while the first is still with Paystack. Wait for it.
  for (const ms of BUSY_WAITS_MS) {
    if (errorOf(reply).code !== "checkout_in_progress") break;
    await sleep(Math.max(ms, Number(reply.retryAfter) * 1000));
    reply = await send();
  }

  if (reply.status === 201) {
    const url = safePaystackUrl((reply.body as { authorization_url?: unknown }).authorization_url);
    if (url) return new Response(null, { status: 303, headers: { ...secureHeaders(), location: url } });
    return again(502, { notice: UNAVAILABLE });
  }
  const error = errorOf(reply);
  if (error.code === "price_changed") {
    // The catalogue this page was made from is old: read it again, so the buyer is shown what the API would charge.
    const offerings = await freshOfferings(at.shop, drop);
    const now = offerings ? readCart(sent.getAll("items"), offerings) : null;
    if (now && "problem" in now) return cartProblem(theme, now.problem);
    if (now && (now.totalMinor !== cart.totalMinor || now.currency !== cart.currency)) return again(409, { cart: now, notice: CHECKOUT_COPY.price_changed });
    return again(409, { notice: PRICE_WAIT });
  }
  // The shop itself cannot take this order: no button to press again.
  if (error.code === "payments_not_configured" || error.code === "payments_test_mode" || error.code === "shop_not_found") return message(theme, reply.status, "Checkout", error.message!);
  if (error.code === "validation_failed") {
    const errors: Partial<Values> = {};
    for (const f of BUYER_FIELDS) if (error.details?.fields?.[f]) errors[f] = serverFieldError(f, error.details.fields[f]);
    return again(reply.status, { errors, notice: CHECK_FIELDS });
  }
  const spent = error.code === "idempotency_key_reused" || error.code === "invalid_idempotency_key";
  const notice = error.code === "checkout_in_progress" ? `${error.message} ${PRESS_AGAIN}` : (error.message ?? UNAVAILABLE);
  return again(reply.status, { notice, retryAfter: reply.retryAfter, ...(spent ? { key: randomUUID() } : {}) });
}
