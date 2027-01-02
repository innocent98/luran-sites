/**
 * Checkout on the secure address: a plain HTML form, no script. THE MONEY PATH.
 *   - the cart arrives as ids and quantities only; every figure shown is the API's quote (at most one per page), nothing is added up here
 *   - a post, "Update total" included, needs the token of this browser's `__Host-` cookie in the form, and must not say it came from
 *     anywhere else (./csrf.ts)
 *   - one rendered form sends one order: its key, bound to what was typed and chosen, makes a double click or a replay return the same payment
 *   - nobody is sent to pay a total they were not shown: the form carries it, only to be COMPARED (by the API, and here when the page is
 *     drawn again), never used as a price; a page with no quote, or with nothing to pay, has no Pay button
 *   - a buyer's details go to the API in the order's body and back into this form, never into a quote, an address or a log
 *   - on a shop with buyer sign-in (./sign-in.ts): the session is sent with the order, a shop that requires one shows the sign-in form
 *     instead, and a session the API no longer knows is forgotten and said, with nothing ordered. The API enforces all of it itself
 */
import { createHash, randomUUID } from "node:crypto";
import type { BoundOffering } from "@/api/schema";
import { CART_PROBLEMS, CHECKOUT_COPY, cleanCheckoutRequest, DELIVERY_CHOICE, DISCOUNT_CODE, IDEMPOTENCY_KEY, UNAVAILABLE, type Quote, type Reply } from "@/api/checkout";
import type { Account } from "@/api/account";
import { askAccount, sendCheckout, sendQuote, visitor, type CheckoutOrder } from "@/api/checkout-handlers";
import type { SignIn } from "@/api/client";
import { formatPrice } from "@/parts/logic";
import { BUYER_FIELDS, requestSignature, safePaystackUrl, serverFieldError, validateBuyer, type BuyerField } from "@/parts/pay";
import { csrfCookie, csrfMatches, newCsrfToken, readForm, saysOurs } from "./csrf";
import { secureHeaders } from "./headers";
import { esc } from "./page";
import { findShop, htmlResponse, notFound } from "./respond";
import { cartCookie, CART_COOKIE, clearCookie, readSession, SESSION_COOKIE } from "./session";
import { ACCOUNT, signInPage, TRY_AGAIN } from "./sign-in";
import { defaultTheme, type ShopTheme } from "./theme";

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
/** The API says the total changed, and its quote still says what the form did. */
const PRICE_WAIT = "Your total changed, and nothing was charged. Wait a minute, then press Pay now again to see the new total. If you have already paid, do not pay again.";
const ENDED = "Your sign-in has ended. Sign in again to use your account.";

// ---------------------------------------------------------------- the cart

type Cart = { items: { offering_id: string; qty: number }[] };

/**
 * `<id>:<qty>,...` against THIS site's catalogue. Anything else, and anything it cannot sell, is a sentence for the buyer. What it
 * costs is the quote's business: nothing is priced here.
 */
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
  const currencies = new Set<string>();
  const items: Cart["items"] = [];
  for (const [id, qty] of wanted) {
    if (qty > MAX_QTY) return { problem: CHECKOUT_COPY.invalid_quantity };
    const offering = offerings.find((o) => o.id === id);
    if (!offering) return { problem: CHECKOUT_COPY.unknown_offering };
    if (!offering.available) return { problem: CHECKOUT_COPY.offering_unavailable_named(offering.name) };
    if (!offering.price || offering.price.amount <= 0) return { problem: CHECKOUT_COPY.not_purchasable };
    currencies.add(offering.price.currency);
    items.push({ offering_id: offering.id, qty });
  }
  if (currencies.size !== 1) return { problem: CHECKOUT_COPY.mixed_currency };
  return { items };
}

/** The buyer's two choices, cut to their shapes. `code` is what was typed, trimmed and upper-cased; it may not be a code at all. */
type Choice = { delivery: string | null; code: string };
const NO_CHOICE: Choice = { delivery: null, code: "" };
const MAX_CODE_CHARS = 40; // room to type one badly; a real code is 24 at most

function readChoice(sent: URLSearchParams): Choice {
  const delivery = sent.get("delivery") ?? "";
  const code = Array.from((sent.get("discount_code") ?? "").trim().toUpperCase()).slice(0, MAX_CODE_CHARS).join("");
  return { delivery: DELIVERY_CHOICE.test(delivery) ? delivery : null, code };
}

/** The total the form says it showed, or null when it does not say one in the only two shapes it is ever written in. */
type Shown = { total: number; currency: string } | null;
function readShown(sent: URLSearchParams): Shown {
  const total = sent.get("total") ?? "";
  const currency = sent.get("currency") ?? "";
  return /^(0|[1-9]\d{0,14})$/.test(total) && /^[A-Z]{3}$/.test(currency) ? { total: Number(total), currency } : null;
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

function field(name: BuyerField, value: string, error: string | undefined, label = FIELD[name].label): string {
  const f = FIELD[name];
  const attrs = `id="f-${name}" name="${name}" maxlength="${f.max}"${error ? ` aria-invalid="true" aria-describedby="e-${name}"` : ""}`;
  // The newline after <textarea> is dropped by the parser; without it, one that starts the value would be.
  const control = f.input ? `<input ${attrs} ${f.input} value="${esc(value)}">` : `<textarea ${attrs} autocomplete="${name === "address" ? "street-address" : "off"}">\n${esc(value)}</textarea>`;
  return `<label class="field" for="f-${name}"><span>${label}</span>${control}${error ? `<small class="error" id="e-${name}">${esc(error)}</small>` : ""}</label>`;
}

const backLink = (theme: ShopTheme) => `<p><a href="${esc(theme.home)}">Back to the shop</a></p>`;

/** A page with one thing to say and the way back. */
const message = (theme: ShopTheme, status: number, title: string, text: string) =>
  htmlResponse(theme, status, { title, body: `<h1>${esc(title)}</h1><p class="notice" role="alert">${esc(text)}</p>${backLink(theme)}` });

const hiddenInputs = (pairs: [string, string][]) => pairs.map(([n, v]) => `<input type="hidden" name="${n}" value="${esc(v)}">`).join("\n");
const noticeLine = (text: string | undefined) => (text ? `<p class="notice error" role="alert">${esc(text)}</p>` : "");

/** A checkout page and a fresh token for its form, set in the cookie of the same answer. */
function checkoutPage(theme: ShopTheme, status: number, retryAfter: string | undefined, body: (token: string) => string, cookies: string[] = []): Response {
  const token = newCsrfToken();
  return htmlResponse(theme, status, { title: "Checkout", body: `<h1>Checkout</h1>\n${body(token)}` }, retryAfter ? { "retry-after": retryAfter } : {}, [csrfCookie(token), ...cookies]);
}

/** The quote's lines and figures, as the quote gives them. */
function summary(theme: ShopTheme, quote: Quote): string {
  const money = (minor: number) => esc(formatPrice({ amount: minor / 100, currency: quote.currency }, "en"));
  const row = (label: string, value: string, total = false) => `<tr${total ? ' class="total"' : ""}><td>${label}</td><td>${value}</td></tr>`;
  const lines = quote.lines.map((l) => row(`${l.qty} x ${esc(l.name)}<br><span class="muted">${money(l.unit_amount_minor)} each</span>`, money(l.line_amount_minor)));
  const delivers = quote.delivery_options.length > 0 || quote.pickup_enabled;
  const zone = quote.delivery_options.find((z) => z.id === quote.delivery);
  const rows = [
    ...lines,
    row("Items", money(quote.items_minor)),
    ...(quote.discount_minor > 0 ? [row(`Discount${quote.discount ? ` (${esc(quote.discount)})` : ""}`, `-${money(quote.discount_minor)}`)] : []),
    ...(delivers ? [row(quote.delivery === "pickup" ? "Pickup" : zone ? `Delivery: ${esc(zone.name)}` : "Delivery", quote.delivery ? money(quote.delivery_minor) : "Choose below")] : []),
    row(delivers && !quote.delivery ? "Total before delivery" : "Total", money(quote.total_minor), true),
  ];
  return `<div class="card">
<table class="lines"><tbody>${rows.join("")}</tbody></table>
<p class="muted">The shop confirms the final price when you pay.</p>
${backLink(theme)}
</div>`;
}

/** The delivery choices and pickup; nothing for a shop that has neither. The checked one is the one the figures were made with. */
function deliveryChoices(quote: Quote): string {
  if (!quote.delivery_options.length && !quote.pickup_enabled) return "";
  const money = (minor: number) => esc(formatPrice({ amount: minor / 100, currency: quote.currency }, "en"));
  const radio = (value: string, label: string, fee?: number) =>
    `<label class="choice"><input type="radio" name="delivery" value="${esc(value)}" required${quote.delivery === value ? " checked" : ""}><span>${label}</span>${fee === undefined ? "" : `<span>${money(fee)}</span>`}</label>`;
  const options = [...quote.delivery_options.map((z) => radio(z.id, esc(z.name), z.fee_minor)), ...(quote.pickup_enabled ? [radio("pickup", "Pick up from the shop")] : [])];
  return `<fieldset><legend>Delivery</legend>\n${options.join("\n")}\n</fieldset>`;
}

const codeField = (value: string, error: string | undefined) =>
  `<label class="field" for="f-discount_code"><span>Discount code (optional)</span><input id="f-discount_code" name="discount_code" type="text" maxlength="${MAX_CODE_CHARS}" autocomplete="off" autocapitalize="characters"${error ? ` aria-invalid="true" aria-describedby="e-discount_code"` : ""} value="${esc(value)}">${error ? `<small class="error" id="e-discount_code">${esc(error)}</small>` : ""}</label>`;

const errorOf = (reply: Reply) => (reply.body as { error?: { code?: string; message?: string; details?: { fields?: Record<string, string> } } }).error ?? {};
/** The shop itself cannot take this order: no button to press again. */
const SHOP_CLOSED: ReadonlySet<string> = new Set(["payments_not_configured", "payments_test_mode", "delivery_unavailable", "shop_not_found"]);

// Before "Pay now" in the form, so that Enter in any field updates the total and never pays.
const UPDATE_BUTTON = `<button class="button second" type="submit" name="action" value="update" formnovalidate>Update total</button>`;

/**
 * A signed-in buyer's address: one of the saved ones (a radio) or another in the box. What is typed in the box wins, so nobody's order
 * goes to a saved address while they are looking at the one they typed.
 */
function savedAddresses(saved: string[], value: string, error: string | undefined, label: string): string {
  const picked = saved.includes(value) ? value : "";
  const radio = (v: string, text: string) => `<label class="choice"><input type="radio" name="saved" value="${esc(v)}"${picked === v ? " checked" : ""}><span>${text}</span></label>`;
  return `<fieldset><legend>Saved addresses</legend>
${[...saved.map((a) => radio(a, esc(a).replace(/\n/g, "<br>"))), radio("", "No saved address")].join("\n")}
</fieldset>
${field("address", picked ? "" : value, error, `${label}: or another one, used instead of a saved one`)}`;
}

const readOnlyEmail = (email: string) =>
  `<label class="field" for="f-email"><span>Email address</span><input id="f-email" name="email" type="email" maxlength="254" readonly value="${esc(email)}"></label>`;

/** The shop that can sell on this host right now. */
type Selling = { host: string; theme: ShopTheme; offerings: BoundOffering[]; signIn: SignIn };

type Form = {
  cart: Cart;
  values: Values;
  choice: Choice;
  key: string;
  status: number;
  errors?: Partial<Values>;
  notice?: string;
  retryAfter?: string;
  /** Say so when the quote no longer agrees with what the form showed; `same` is what to say when it still does. */
  compare?: { shown: Shown; same?: string };
  /** The buyer's session cookie, on a shop with sign-in. */
  session: string | null;
  /** The API has just said this session is over. */
  ended?: boolean;
  /** The API says this order needs a sign-in, whatever this renderer last heard. */
  mustSignIn?: boolean;
  /** Fill the empty fields from the account: a page the buyer has not typed into. */
  prefill?: boolean;
};

/** The account behind the session: `ended` when the API no longer knows it, `unknown` when it cannot say. */
async function lookUp(at: Selling, req: Request, session: string): Promise<Account | "ended" | "unknown"> {
  const who = visitor(req, at.host, "account");
  if ("stop" in who) return "unknown";
  const reply = await askAccount(at.host, who.ip, session);
  if (reply.status === 200) return (reply.body as { account: Account }).account;
  return reply.status === 401 ? "ended" : "unknown";
}

/** The cart priced by the API (one quote), the buyer's choices and details, and the buttons. Without a quote there is nothing to pay. */
async function formPage(at: Selling, req: Request, form: Form): Promise<Response> {
  const { theme } = at;
  const { cart, errors = {} } = form;
  let { status, notice, retryAfter, choice, values } = form;
  const possibleCode = DISCOUNT_CODE.test(choice.code);

  // Who is buying, before anything is drawn.
  let account: Account | null = null;
  let signed = false;
  let ended = !!form.ended;
  if (form.session) {
    const found = await lookUp(at, req, form.session);
    if (found === "ended") ended = true;
    else if (found !== "unknown") {
      account = found;
      signed = true;
    }
    // Their own post still has the address the page showed. A fresh page does not, and must not quietly turn into a guest's.
    else if (values.email) signed = true;
    else return message(theme, 503, "Checkout", TRY_AGAIN);
  }
  const cookies = [...(at.signIn.enabled ? [cartCookie(cart.items)] : []), ...(ended ? [clearCookie(SESSION_COOKIE)] : [])];
  if (ended && !notice) notice = ENDED;
  if (!signed && (at.signIn.required || form.mustSignIn)) {
    const title = "Sign in to check out";
    return signInPage(theme, { status, title, notice: ended ? ENDED : form.mustSignIn || status === 401 ? CHECKOUT_COPY.sign_in_required : notice, cookies });
  }
  const saved = account?.addresses ?? [];
  if (account) {
    values = { ...values, email: account.email };
    if (form.prefill) values = { ...values, name: values.name || account.name, phone: values.phone || account.phone, address: values.address || (saved[0] ?? "") };
  }

  const who = visitor(req, at.host, "quote");
  const reply = "stop" in who ? who.stop : await sendQuote(at.host, who.ip, { items: cart.items, ...(choice.delivery ? { delivery: choice.delivery } : {}), ...(possibleCode ? { discount_code: choice.code } : {}) });
  const quote = reply.status === 200 ? (reply.body as { quote: Quote }).quote : null;

  if (!quote) {
    const error = errorOf(reply);
    if (error.code && CART_PROBLEMS.has(error.code)) return cartProblem(theme, error.message!);
    if (error.code && SHOP_CLOSED.has(error.code)) return message(theme, reply.status, "Checkout", error.message!);
    if (error.code === "unknown_delivery") choice = { ...choice, delivery: null }; // the next try asks without it
    notice = [...new Set([notice, error.message].filter(Boolean))].join(" ");
    if (status < 400) status = reply.status;
    retryAfter = reply.retryAfter ?? retryAfter;
  } else if (quote.delivery_unavailable) {
    // Asking for their details would end in a refusal at Pay: say so now.
    return message(theme, 409, "Checkout", CHECKOUT_COPY.delivery_unavailable);
  } else if (form.compare) {
    const { shown, same } = form.compare;
    if (shown && shown.total === quote.total_minor && shown.currency === quote.currency) notice = same ?? notice;
    else {
      notice = status === 409 || status === 422 ? CHECKOUT_COPY.price_changed : `${notice} ${CHECKOUT_COPY.price_changed}`;
      if (status === 422) status = 409;
    }
  }

  // Nothing to pay, so no button that the API would only refuse. Not said while a delivery fee can still be added.
  const free = !!quote && quote.total_minor === 0 && (quote.delivery !== null || !quote.delivery_options.some((z) => z.fee_minor > 0));
  if (free) notice = CHECKOUT_COPY.order_too_small;
  const zoned = !!quote?.delivery_options.length;

  const codeError = choice.code && (!possibleCode || quote?.discount_error) ? CHECKOUT_COPY.discount_error : undefined;
  const addressLabel = zoned ? "Delivery address (needed for delivery)" : undefined;
  const control = (f: BuyerField): string => {
    if (f === "email" && signed) return readOnlyEmail(values.email);
    if (f === "address" && saved.length) return savedAddresses(saved, values.address, errors.address, addressLabel ?? "Delivery address (optional)");
    return field(f, values[f], errors[f], f === "address" ? addressLabel : undefined);
  };
  const whoIs = signed
    ? `<p class="muted">Signed in as <strong>${esc(values.email)}</strong>. <a href="${ACCOUNT}">Your account</a></p>`
    : at.signIn.enabled
      ? `<p class="muted"><a href="/_luran/sign-in">Sign in</a> to use your saved details.</p>`
      : "";
  return checkoutPage(theme, status, retryAfter, (token) => {
    const hidden: [string, string][] = [
      ["items", cart.items.map((i) => `${i.offering_id}:${i.qty}`).join(",")],
      ...(quote ? ([["total", String(quote.total_minor)], ["currency", quote.currency]] as [string, string][]) : choice.delivery ? ([["delivery", choice.delivery]] as [string, string][]) : []),
      ["csrf", token],
      ["key", form.key],
    ];
    return `${noticeLine(notice)}
${quote ? summary(theme, quote) : ""}
${whoIs}
<form method="post" action="/_luran/checkout">
${hiddenInputs(hidden)}
${quote ? deliveryChoices(quote) : ""}
${codeField(choice.code, codeError)}
${UPDATE_BUTTON}
${BUYER_FIELDS.map(control).join("\n")}
${!quote ? backLink(theme) : free ? "" : `<p class="muted">You pay the shop directly, on Paystack's secure page. We never see your card details.</p>\n<button class="button" type="submit">Pay now</button>`}
</form>`;
  }, cookies);
}

/**
 * The first try is still with the payment service. No quote is asked: our own waiting order may already hold the discount code, and
 * a new total would make a second order. The button sends what was sent, under the same key, so the API answers with the same payment.
 */
function waitingPage(theme: ShopTheme, status: number, notice: string, retryAfter: string | undefined, sent: [string, string][]): Response {
  return checkoutPage(theme, status, retryAfter, (token) => `${noticeLine(notice)}
<form method="post" action="/_luran/checkout">
${hiddenInputs([...sent, ["csrf", token]])}
<button class="button" type="submit">Pay now</button>
</form>
${backLink(theme)}`);
}

const closed = (theme: ShopTheme) => message(theme, 503, "Checkout", "This shop is not taking orders right now. Please try again later.");
const cartProblem = (theme: ShopTheme, problem: string) => message(theme, 422, "Your cart", problem);

/** The shop that can sell on this host right now, or the answer to give instead. */
async function sellingShop(rawHost: string): Promise<Response | Selling> {
  const found = await findShop(rawHost);
  if (found === "not_found") return notFound();
  if (found === "unavailable") return htmlResponse(defaultTheme(""), 503, { title: "Checkout", body: `<h1>We could not load this shop</h1><p>Please try again in a minute.</p>` });
  const { host, shop } = found;
  // Only a published bundle site takes payments.
  if (shop.state !== "published" || !shop.bundle) return closed(shop.theme);
  return { host, theme: shop.theme, offerings: shop.bundle.bound.offerings, signIn: shop.signIn };
}

// ---------------------------------------------------------------- GET

export async function showCheckout(req: Request, rawHost: string): Promise<Response> {
  const at = await sellingShop(rawHost);
  if (at instanceof Response) return at;
  const cart = readCart(new URL(req.url).searchParams.getAll("items"), at.offerings);
  if ("problem" in cart) return cartProblem(at.theme, cart.problem);
  const session = at.signIn.enabled ? readSession(req.headers.get("cookie")) : null;
  return formPage(at, req, { cart, values: EMPTY, choice: NO_CHOICE, key: randomUUID(), status: 200, session, prefill: true });
}

// ---------------------------------------------------------------- POST

/**
 * The key sent to the API: this rendered form AND exactly what it now says, delivery, code and total included. A double click or a
 * replay repeats it, so the API answers with the same payment; a changed address after "back", or a changed choice or total, is a
 * new order.
 */
const orderKey = (formKey: string, order: CheckoutOrder) =>
  createHash("sha256")
    .update(`${formKey}\n${requestSignature(order)}\n${JSON.stringify([order.delivery ?? null, order.discount_code ?? null])}\n${order.expected_currency} ${order.expected_total_minor}`)
    .digest("base64url");

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Deps = { sleep?: (ms: number) => Promise<void> };

export async function submitCheckout(req: Request, rawHost: string, { sleep = wait }: Deps = {}): Promise<Response> {
  const at = await sellingShop(rawHost);
  if (at instanceof Response) return at;
  const { host, theme } = at;
  const sent = await readForm(req, host);
  if (typeof sent === "number") return message(theme, sent, "Checkout", sent === 413 ? CHECKOUT_COPY.payload_too_large : REFUSED);

  const cart = readCart(sent.getAll("items"), at.offerings);
  if ("problem" in cart) return cartProblem(theme, cart.problem);
  const typed = (name: string) => (sent.get(name) ?? "").replace(/\r\n?/g, "\n").trim();
  const values = Object.fromEntries(BUYER_FIELDS.map((f) => [f, typed(f)])) as Values;
  values.address ||= typed("saved"); // the ticked saved address, unless another was typed
  const given = sent.get("key") ?? "";
  const key = IDEMPOTENCY_KEY.test(given) ? given : randomUUID();
  const choice = readChoice(sent);
  // What the buyer was shown. It is compared, never read as a price.
  const shown = readShown(sent);
  const session = at.signIn.enabled ? readSession(req.headers.get("cookie")) : null;
  const again = (status: number, extra: Partial<Form>) => formPage(at, req, { cart, values, choice, key, status, session, ...extra });

  if (!csrfMatches(req.headers.get("cookie"), sent.get("csrf"))) {
    // What was typed comes back only when the browser says this post was our own page's: a form made elsewhere must not fill ours.
    const ours = saysOurs(req.headers, host);
    return again(403, ours ? { notice: STALE, compare: { shown } } : { values: EMPTY, choice: NO_CHOICE, notice: STALE, prefill: true });
  }
  if (sent.get("action") === "update") return again(200, {});
  if (at.signIn.required && !session) return again(401, {});

  // A signed-in order carries the account's address (the API puts it there itself): the shown one is not the buyer's to correct.
  const checked = validateBuyer(session ? { ...values, email: "signed-in@account.invalid" } : values);
  if (!checked.ok) return again(422, { errors: checked.errors, notice: CHECK_FIELDS, compare: { shown } });
  if (!shown) return again(409, { notice: CHECKOUT_COPY.price_changed });
  if (choice.code && !DISCOUNT_CODE.test(choice.code)) return again(422, { notice: CHECKOUT_COPY.invalid_discount_code });
  const who = visitor(req, host, "create");
  if ("stop" in who) return again(who.stop.status, { notice: errorOf(who.stop).message, retryAfter: who.stop.retryAfter, compare: { shown } });

  const order: CheckoutOrder = {
    ...cleanCheckoutRequest({ items: cart.items, buyer: { ...checked.buyer, email: values.email } })!,
    ...(choice.delivery ? { delivery: choice.delivery } : {}),
    ...(choice.code ? { discount_code: choice.code } : {}),
    expected_total_minor: shown.total,
    expected_currency: shown.currency,
  };
  const send = () => sendCheckout(host, who.ip, order, orderKey(key, order), session);
  let reply = await send();
  // A double click: the browser shows the answer to the second request, while the first is still with Paystack. Wait for it.
  for (const ms of BUSY_WAITS_MS) {
    if (errorOf(reply).code !== "checkout_in_progress") break;
    await sleep(Math.max(ms, Number(reply.retryAfter) * 1000));
    reply = await send();
  }

  if (reply.status === 201) {
    const url = safePaystackUrl((reply.body as { authorization_url?: unknown }).authorization_url);
    // The cart is on its way to being paid: signing in later must not bring it back.
    if (url) return new Response(null, { status: 303, headers: { ...secureHeaders(), location: url, ...(at.signIn.enabled ? { "set-cookie": clearCookie(CART_COOKIE) } : {}) } });
    return again(502, { notice: UNAVAILABLE, compare: { shown } });
  }
  const error = errorOf(reply);
  // Nothing was ordered. What was typed stays on the page; a saved address stays only if the session does.
  if (error.code === "session_expired") return again(401, { session: null, ended: true, notice: error.message });
  if (error.code === "sign_in_required") return again(401, { session: null, mustSignIn: true });
  if (error.code === "checkout_in_progress") {
    const carried: [string, string][] = [
      ["items", cart.items.map((i) => `${i.offering_id}:${i.qty}`).join(",")],
      ["total", String(shown.total)],
      ["currency", shown.currency],
      ["key", key],
      ...(choice.delivery ? ([["delivery", choice.delivery]] as [string, string][]) : []),
      ...(choice.code ? ([["discount_code", choice.code]] as [string, string][]) : []),
      ...BUYER_FIELDS.map((f): [string, string] => [f, values[f]]),
    ];
    return waitingPage(theme, reply.status, `${error.message} ${PRESS_AGAIN}`, reply.retryAfter, carried);
  }
  // The API's total is not the one shown (a price or a choice changed): nothing was started, and the quote says what it is now.
  if (error.code === "price_changed") return again(409, { compare: { shown, same: PRICE_WAIT } });
  if (error.code && SHOP_CLOSED.has(error.code)) return message(theme, reply.status, "Checkout", error.message!);
  if (error.code === "validation_failed") {
    const errors: Partial<Values> = {};
    for (const f of BUYER_FIELDS) if (error.details?.fields?.[f]) errors[f] = serverFieldError(f, error.details.fields[f]);
    return again(reply.status, { errors, notice: CHECK_FIELDS, compare: { shown } });
  }
  // Refusals of a choice: the new figures are on the page, and the sentence says what to do about it.
  if (error.code === "delivery_required" || error.code === "unknown_delivery") return again(reply.status, { notice: error.message, choice: { ...choice, delivery: null } });
  if (error.code === "invalid_discount_code" || error.code === "order_too_small") return again(reply.status, { notice: error.message });
  const spent = error.code === "idempotency_key_reused" || error.code === "invalid_idempotency_key";
  return again(reply.status, { notice: error.message ?? UNAVAILABLE, retryAfter: reply.retryAfter, compare: { shown }, ...(spent ? { key: randomUUID() } : {}) });
}
