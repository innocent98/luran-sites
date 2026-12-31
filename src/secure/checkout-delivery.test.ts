// Run: npx tsx --test "src/secure/*.test.ts"
// Delivery, pickup and discount codes on the secure checkout page, against the mock Luran API. THE MONEY PATH: every total on the page
// is the API's quote, nobody is sent to pay a total they were not shown, and one render asks for at most one quote.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { CHECKOUT_COPY } from "@/api/checkout";
import { secureHeaders } from "./headers";
import { SECURE, startShop } from "./test-shop";

type Handler = (req: Request, ctx: { params: Promise<{ host: string }> }) => Promise<Response>;
let shop: Awaited<ReturnType<typeof startShop>>;
let GET: Handler;
let POST: Handler;
before(async () => {
  shop = await startShop();
  ({ GET, POST } = await import("@/app/lsb/secure-checkout/[host]/route"));
});
after(() => shop.stop());
beforeEach(() => shop.reset());

const ITEMS = "off_agbada:1"; // NGN 185,000
const BUYER = { name: "Adaeze Qwertyson", phone: "+234 801 555 0199", email: "adaeze.q@buyer.test", address: "14 Marina Close\r\nLekki", note: "Ring the zebra bell" };
const SECRETS = ["Adaeze", "Qwertyson", "555 0199", "555%200199", "adaeze.q", "Marina", "zebra"];

const LAGOS = { id: "zone_lagos", name: "Lagos", fee_minor: 150_000 };
const ISLAND = { id: "zone_island", name: "Island", fee_minor: 150_000 }; // the same fee as Lagos, on purpose
const ABUJA = { id: "zone_abuja", name: "Abuja", fee_minor: 400_000 };
const SAVE10 = { code: "SAVE10", kind: "percent", value: 10, max_uses: 50 };
const LESS5 = { code: "LESS5", kind: "percent", value: 10, max_uses: 50 }; // the same money off as SAVE10
const configure = (extra: Record<string, unknown> = {}) =>
  shop.control("shop", { slug: "store-fashion", delivery_zones: [LAGOS, ISLAND, ABUJA], pickup_enabled: true, codes: [SAVE10, LESS5], ...extra });

const ctx = () => ({ params: Promise.resolve({ host: SECURE }) });
const IP = "203.0.113.7";
const get = (items = ITEMS, ip: string | null = IP) => GET(new Request(`https://${SECURE}/_luran/checkout?items=${items}`, ip ? { headers: { "x-real-ip": ip } } : {}), ctx());

const hidden = (html: string, name: string) => new RegExp(`<input type="hidden" name="${name}" value="([^"]*)">`).exec(html)?.[1] ?? "";
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const formOf = (res: Response, html: string) => ({ cookie: cookieOf(res), csrf: hidden(html, "csrf"), key: hidden(html, "key"), items: hidden(html, "items"), total: hidden(html, "total"), currency: hidden(html, "currency") });
type Form = ReturnType<typeof formOf>;
async function open(items = ITEMS) {
  const res = await get(items);
  const html = await res.text();
  return { res, html, form: formOf(res, html) };
}

type Opts = { values?: Record<string, string>; headers?: Record<string, string | null>; ip?: string };
function send(form: Form, opts: Opts = {}) {
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", origin: "null", "sec-fetch-site": "same-origin", cookie: form.cookie, "x-real-ip": opts.ip ?? IP };
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    if (v === null) delete headers[k];
    else headers[k] = v;
  }
  const body = new URLSearchParams({ items: form.items, total: form.total, currency: form.currency, csrf: form.csrf, key: form.key, ...BUYER, ...opts.values }).toString();
  return POST(new Request(`https://${SECURE}/_luran/checkout`, { method: "POST", headers, body }), ctx());
}
async function post(form: Form, opts: Opts = {}) {
  const res = await send(form, opts);
  const html = await res.text();
  for (const [k, v] of Object.entries(secureHeaders())) assert.equal(res.headers.get(k), v, k);
  return { res, html, form: formOf(res, html) };
}
const update = (form: Form, values: Record<string, string> = {}, opts: Opts = {}) => post(form, { ...opts, values: { action: "update", ...values } });

/** A summary row's amount, by its label. */
const row = (html: string, label: string) => new RegExp(`<tr(?: class="total")?><td>${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</td><td>([^<]*)</td></tr>`).exec(html)?.[1]?.replace(/\u00a0/g, " ") ?? null;
const radio = (html: string, value: string) => new RegExp(`<input type="radio" name="delivery" value="${value}"[^>]*>`).exec(html)?.[0] ?? null;
const notice = (html: string) => /<p class="notice error" role="alert">([^<]*)<\/p>/.exec(html)?.[1]?.replaceAll("&#39;", "'") ?? "";
const quoteBody = (i = -1) => JSON.parse(shop.quotes().at(i)!.body);
const createBody = (i = -1) => JSON.parse(shop.creates().at(i)!.body);
const hasPay = (html: string) => />Pay now<\/button>/.test(html);
const noSecretsOutside = () => {
  const seen = [...shop.logs, ...shop.calls.map((c) => c.url), ...shop.quotes().map((c) => c.body)].join("\n");
  for (const s of SECRETS) assert.ok(!seen.includes(s), `"${s}" left the checkout request`);
};

// ---------------------------------------------------------------- what the page shows

test("no zones and no pickup: no delivery section; a code field, Update total, and totals from one quote with the visitor's address", async () => {
  const { res, html, form } = await open();
  assert.equal(res.status, 200);
  assert.ok(!html.includes('name="delivery"') && !html.includes("<fieldset"));
  assert.match(html, /<input [^>]*name="discount_code"/);
  assert.match(html, /<button[^>]*type="submit" name="action" value="update" formnovalidate>Update total<\/button>/);
  assert.ok(html.indexOf('value="update"') < html.indexOf(">Pay now</button>"), "Enter in a field updates the total, it never pays");
  assert.equal(row(html, "Items"), "NGN 185,000");
  assert.equal(row(html, "Total"), "NGN 185,000");
  assert.equal(row(html, "Delivery"), null);
  assert.equal(form.total, "18500000");
  assert.equal(form.currency, "NGN");
  assert.equal(shop.quotes().length, 1);
  const [call] = shop.quotes();
  assert.ok(call.url.endsWith(`/public/sites/${SECURE}/checkout/quote`), call.url);
  assert.equal(call.method, "POST");
  assert.equal(call.headers["x-luran-client-ip"], IP);
  assert.equal(call.headers["x-renderer-key"], "k");
  assert.deepEqual(quoteBody(), { items: [{ offering_id: "off_agbada", qty: 1 }] });
  assert.equal(shop.creates().length, 0);
});

test("every figure on the page is the quote's, even where it does not add up: nothing is computed here", async () => {
  shop.stub.quote = () =>
    Response.json({
      currency: "NGN",
      items_minor: 111_00,
      discount_minor: 7_00,
      delivery_minor: 13_00,
      total_minor: 999_00,
      lines: [{ name: "From the API", qty: 3, unit_amount_minor: 41_00, line_amount_minor: 57_00 }],
      delivery_options: [{ id: "z1", name: "Zone one", fee_minor: 13_00 }],
      pickup_enabled: false,
      delivery: "z1",
      discount: "ODD",
      discount_error: null,
    });
  const { html, form } = await open();
  for (const [label, amount] of [["Items", "NGN 111"], ["Discount (ODD)", "-NGN 7"], ["Delivery: Zone one", "NGN 13"], ["Total", "NGN 999"]]) assert.equal(row(html, label), amount, label);
  const text = html.replace(/\u00a0/g, " ");
  assert.ok(text.includes("3 x From the API") && text.includes("NGN 41 each") && text.includes("NGN 57"));
  assert.ok(!text.includes("185,000"));
  assert.equal(form.total, "99900");
});

test("zones and pickup are radios with their fees; nothing is chosen for the buyer and the total says so", async () => {
  await configure();
  const { html } = await open();
  for (const z of [LAGOS, ISLAND, ABUJA]) assert.ok(radio(html, z.id), z.id);
  assert.ok(radio(html, "pickup"));
  assert.ok(!/<input type="radio"[^>]* checked/.test(html));
  assert.match(radio(html, "pickup")!, / required/);
  const text = html.replace(/\u00a0/g, " ");
  assert.ok(text.includes("Lagos") && text.includes("NGN 1,500") && text.includes("NGN 4,000") && text.includes("Pick up from the shop"));
  assert.equal(row(html, "Delivery"), "Choose below");
  assert.equal(row(html, "Total before delivery"), "NGN 185,000");
});

test("Update total: one quote with the choice and code, the new figures, what was typed kept, the same order key, a fresh token, nothing started", async () => {
  await configure();
  const first = await open();
  shop.calls.length = 0;
  const { res, html, form } = await update(first.form, { delivery: ABUJA.id, discount_code: " save10 ", phone: "", email: "" });
  assert.equal(res.status, 200);
  assert.equal(shop.quotes().length, 1);
  assert.equal(shop.creates().length, 0);
  assert.deepEqual(quoteBody(), { items: [{ offering_id: "off_agbada", qty: 1 }], delivery: ABUJA.id, discount_code: "SAVE10" });
  assert.equal(row(html, "Items"), "NGN 185,000");
  assert.equal(row(html, "Discount (SAVE10)"), "-NGN 18,500");
  assert.equal(row(html, "Delivery: Abuja"), "NGN 4,000");
  assert.equal(row(html, "Total"), "NGN 170,500");
  assert.equal(form.total, "17050000");
  assert.match(radio(html, ABUJA.id)!, / checked/);
  assert.ok(html.includes('value="SAVE10"') && html.includes('value="Adaeze Qwertyson"') && html.includes("14 Marina Close\nLekki</textarea>"));
  assert.ok(!html.includes('aria-invalid="true"'), "an unfinished form is not complained about");
  assert.equal(form.key, first.form.key);
  assert.notEqual(form.csrf, first.form.csrf);
  assert.equal(form.cookie, `__Host-luran_csrf=${form.csrf}`);
  noSecretsOutside();
});

test("Update total passes the same checks as Pay: another site's post asks nothing, a form without its token is told so", async () => {
  await configure();
  const first = await open();
  shop.calls.length = 0;
  const foreign: NonNullable<Opts["headers"]>[] = [{ "sec-fetch-site": "cross-site" }, { origin: "https://evil.example", "sec-fetch-site": null }];
  for (const headers of foreign) {
    const { res, html } = await update(first.form, { delivery: ABUJA.id }, { headers });
    assert.equal(res.status, 403);
    assert.ok(!html.includes("<form"));
  }
  assert.equal(shop.calls.filter((c) => c.method === "POST").length, 0, "no quote, no order");
  const { res, html } = await update(first.form, { delivery: ABUJA.id }, { headers: { cookie: null } });
  assert.equal(res.status, 403);
  assert.match(html, /Allow cookies/);
  assert.equal(shop.quotes().length, 1);
  assert.equal(shop.creates().length, 0);
});

// ---------------------------------------------------------------- paying

test("Pay after Update total: the API is told the choice, the code and the total shown, and charges exactly that", async () => {
  await configure();
  const shown = await update((await open()).form, { delivery: ABUJA.id, discount_code: "SAVE10" });
  shop.calls.length = 0;
  const res = await send(shown.form, { values: { delivery: ABUJA.id, discount_code: "SAVE10" } });
  assert.equal(res.status, 303);
  assert.equal(shop.quotes().length, 0, "no page is rendered, so no quote is spent");
  const body = createBody();
  assert.equal(body.delivery, ABUJA.id);
  assert.equal(body.discount_code, "SAVE10");
  assert.equal(body.expected_total_minor, 17_050_000);
  assert.equal(body.expected_currency, "NGN");
  const [order] = await shop.orders();
  assert.equal(order.amount_minor, 17_050_000);
  noSecretsOutside();
});

test("Pay when the choice changed since the shown total: refused with the new total, then paid on the next press", async () => {
  await configure();
  const changes: [Record<string, string>, string, string][] = [
    [{ delivery: ABUJA.id }, "18900000", "NGN 189,000"],
    [{ delivery: "pickup", discount_code: "SAVE10" }, "16650000", "NGN 166,500"],
  ];
  for (const [values, total, label] of changes) {
    const first = await open();
    shop.calls.length = 0;
    const { res, html, form } = await post(first.form, { values });
    assert.equal(res.status, 409, label);
    assert.equal(notice(html), CHECKOUT_COPY.price_changed);
    assert.equal(row(html, "Total"), label);
    assert.equal(form.total, total);
    assert.equal(shop.quotes().length, 1);
    assert.equal(shop.creates().length, 1, "asked once, refused");
    assert.equal((await shop.orders()).length, 0);
    assert.equal((await send(form, { values })).status, 303);
    assert.equal((await shop.orders())[0].amount_minor, Number(total));
    await shop.reset();
    await configure();
  }
});

test("a code removed after it was taken off the total: the higher total is shown first", async () => {
  await configure();
  const shown = await update((await open()).form, { delivery: "pickup", discount_code: "SAVE10" });
  const { res, form } = await post(shown.form, { values: { delivery: "pickup", discount_code: "" } });
  assert.equal(res.status, 409);
  assert.equal(form.total, "18500000");
  assert.equal((await shop.orders()).length, 0);
});

test("the order key covers the delivery choice and the code, even when the total is the same", async () => {
  await configure();
  const shown = await update((await open()).form, { delivery: LAGOS.id, discount_code: "SAVE10" });
  const tries = [
    { delivery: LAGOS.id, discount_code: "SAVE10" },
    { delivery: ISLAND.id, discount_code: "SAVE10" },
    { delivery: LAGOS.id, discount_code: "LESS5" },
  ];
  for (const values of tries) assert.equal((await send(shown.form, { values })).status, 303);
  assert.equal(new Set(shop.creates().map((c) => c.headers["idempotency-key"])).size, 3);
  assert.equal((await shop.orders()).length, 3);
});

test("a double click with a code that has one use left ends at one payment", async () => {
  await configure({ codes: [{ ...SAVE10, max_uses: 1 }] });
  const values = { delivery: "pickup", discount_code: "SAVE10" };
  const shown = await update((await open()).form, values);
  const [a, b] = await Promise.all([send(shown.form, { values }), send(shown.form, { values })]);
  assert.deepEqual([a.status, b.status], [303, 303]);
  assert.equal(a.headers.get("location"), b.headers.get("location"));
  assert.equal((await shop.orders()).length, 1);
});

test("still in progress: no quote is asked (our own order may hold the code), and the same order is sent again by the button", async () => {
  await configure({ codes: [{ ...SAVE10, max_uses: 1 }] });
  const values = { delivery: ABUJA.id, discount_code: "SAVE10" };
  const shown = await update((await open()).form, values);
  shop.stub.checkout = () => Response.json({ error: { code: "checkout_in_progress", message: "x" } }, { status: 409, headers: { "retry-after": "1" } });
  shop.calls.length = 0;
  const { submitCheckout } = await import("./checkout");
  const body = new URLSearchParams({ ...shown.form, ...BUYER, ...values }).toString();
  const res = await submitCheckout(new Request(`https://${SECURE}/_luran/checkout`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin", cookie: shown.form.cookie, "x-real-ip": IP }, body }), SECURE, { sleep: async () => {} });
  const html = await res.text();
  assert.equal(res.status, 409);
  assert.equal(shop.quotes().length, 0);
  assert.ok(html.includes(CHECKOUT_COPY.checkout_in_progress));
  const again = formOf(res, html);
  assert.equal(again.key, shown.form.key);
  assert.equal(again.total, shown.form.total);
  assert.equal(hidden(html, "delivery"), ABUJA.id);
  assert.equal(hidden(html, "discount_code"), "SAVE10");
  assert.equal(hidden(html, "email"), BUYER.email);
  assert.ok(hasPay(html));
  // What the button posts is what was posted before: the same key reaches the API.
  shop.stub.checkout = null;
  const carried = Object.fromEntries(["delivery", "discount_code", "name", "phone", "email", "address", "note"].map((n) => [n, hidden(html, n)]));
  const before = shop.calls.length;
  assert.equal((await send(again, { values: carried })).status, 303);
  assert.ok(shop.calls.length > before);
  assert.equal((await shop.orders())[0].amount_minor, 17_050_000);
});

test("one render, at most one quote; a payment that goes through asks none", async () => {
  await configure();
  const first = await open();
  const count = () => shop.quotes().length;
  assert.equal(count(), 1);
  await update(first.form, { delivery: ABUJA.id });
  assert.equal(count(), 2);
  await post(first.form, { values: { name: "" } });
  assert.equal(count(), 3);
  await post(first.form, { values: { delivery: ABUJA.id } }); // price_changed
  assert.equal(count(), 4);
  await post(first.form, { headers: { cookie: null } });
  assert.equal(count(), 5);
});

// ---------------------------------------------------------------- codes

test("a code that is not valid: the total without it, said under the field; pressing Pay with it stores nothing", async () => {
  await configure();
  const shown = await update((await open()).form, { delivery: "pickup", discount_code: "NOPE99" });
  assert.equal(shown.res.status, 200);
  assert.match(shown.html, /id="e-discount_code">That code is not valid or has ended\.</);
  assert.ok(shown.html.includes('value="NOPE99"'));
  assert.equal(shown.form.total, "18500000");
  const paid = await post(shown.form, { values: { delivery: "pickup", discount_code: "NOPE99" } });
  assert.equal(paid.res.status, 422);
  assert.equal(notice(paid.html), CHECKOUT_COPY.invalid_discount_code);
  assert.match(paid.html, /id="e-discount_code"/);
  assert.equal((await shop.orders()).length, 0);
});

test("what cannot be a code is never sent anywhere, and comes back as text", async () => {
  await configure();
  const first = await open();
  const nasty = `"><script>x</script>`;
  shop.calls.length = 0;
  const shown = await update(first.form, { discount_code: nasty });
  assert.equal(shown.res.status, 200);
  assert.ok(!shown.html.includes("<script>"));
  assert.match(shown.html, /id="e-discount_code"/);
  assert.equal(quoteBody().discount_code, undefined);
  const paid = await post(shown.form, { values: { delivery: "pickup", discount_code: nasty } });
  assert.equal(paid.res.status, 422);
  assert.equal(shop.creates().length, 0);
  assert.ok(!paid.html.includes("<script>"));
});

test("an order the discount makes free is refused in plain words", async () => {
  await configure({ codes: [{ code: "ALLOFF", kind: "fixed", value: 99_000_000, max_uses: 5 }] });
  const values = { delivery: "pickup", discount_code: "ALLOFF" };
  const shown = await update((await open()).form, values);
  assert.equal(row(shown.html, "Total"), "NGN 0");
  assert.ok(!hasPay(shown.html), "a button that always fails is not offered");
  assert.equal(notice(shown.html), CHECKOUT_COPY.order_too_small);
  assert.match(shown.html, />Update total<\/button>/);
  const paid = await post(shown.form, { values });
  assert.equal(paid.res.status, 422);
  assert.equal(notice(paid.html), CHECKOUT_COPY.order_too_small);
  assert.ok(!hasPay(paid.html));
  assert.equal((await shop.orders()).length, 0);
});

test("nothing to pay before a delivery fee is added: no verdict yet, and the zone brings the Pay button's total", async () => {
  await configure({ codes: [{ code: "ALLOFF", kind: "fixed", value: 99_000_000, max_uses: 5 }] });
  const open0 = await update((await open()).form, { discount_code: "ALLOFF" });
  assert.equal(row(open0.html, "Total before delivery"), "NGN 0");
  assert.equal(notice(open0.html), "");
  const zoned = await update(open0.form, { delivery: ABUJA.id, discount_code: "ALLOFF" });
  assert.equal(row(zoned.html, "Total"), "NGN 4,000");
  assert.ok(hasPay(zoned.html));
});

// ---------------------------------------------------------------- the address

const addressLabel = (html: string) => /<label class="field" for="f-address"><span>([^<]*)<\/span>/.exec(html)?.[1];

test("the address is needed for a zone delivery: the label says so, and an order without one is refused under the field", async () => {
  assert.equal(addressLabel((await open()).html), "Delivery address (optional)");
  await configure({ delivery_zones: [] }); // pickup only
  assert.equal(addressLabel((await open()).html), "Delivery address (optional)");
  await configure();
  const first = await open();
  assert.equal(addressLabel(first.html), "Delivery address (needed for delivery)");
  const shown = await update(first.form, { delivery: ABUJA.id });
  const { res, html } = await post(shown.form, { values: { delivery: ABUJA.id, address: "  " } });
  assert.equal(res.status, 422);
  assert.match(html, /id="e-address">Enter the address to deliver to\.</);
  assert.equal((await shop.orders()).length, 0);
  const pickup = await update(shown.form, { delivery: "pickup" });
  assert.equal((await send(pickup.form, { values: { delivery: "pickup", address: "" } })).status, 303);
});

// ---------------------------------------------------------------- delivery prices out of date

test("delivery prices that need updating: no free delivery on the page, and the refusal is one message with no Pay button", async () => {
  await configure({ delivery_zones: [], pickup_enabled: false });
  const { html, form } = await open();
  assert.ok(!html.includes('name="delivery"'));
  assert.equal(row(html, "Delivery"), null);
  shop.stub.checkout = () => Response.json({ error: { code: "delivery_unavailable", message: "UPSTREAM" } }, { status: 409 });
  const paid = await post(form);
  assert.equal(paid.res.status, 409);
  assert.ok(paid.html.replaceAll("&#39;", "'").includes("This shop's delivery prices need updating. Please contact the shop to order."));
  assert.ok(!paid.html.includes("<form") && !paid.html.includes("UPSTREAM"));
});

// ---------------------------------------------------------------- delivery refusals, escaping

test("no delivery chosen, or a zone that is gone: told to choose, shown the choices, nothing stored", async () => {
  await configure();
  const first = await open();
  const none = await post(first.form); // the total matches (no fee yet), so only the API can refuse it
  assert.equal(none.res.status, 422);
  assert.equal(notice(none.html), CHECKOUT_COPY.delivery_required);
  assert.ok(radio(none.html, ABUJA.id));
  await configure({ delivery_zones: [LAGOS] });
  const gone = await post(first.form, { values: { delivery: ABUJA.id } });
  assert.equal(gone.res.status, 422);
  assert.equal(notice(gone.html), CHECKOUT_COPY.unknown_delivery);
  assert.ok(radio(gone.html, LAGOS.id) && !radio(gone.html, ABUJA.id));
  assert.equal(quoteBody().delivery, undefined, "asked again without the choice that is gone");
  assert.equal((await shop.orders()).length, 0);
});

test("a zone's name is text on the page", async () => {
  await configure({ delivery_zones: [{ id: "z1", name: `<script>alert(1)</script> & "co"`, fee_minor: 100 }] });
  const { html } = await update((await open()).form, { delivery: "z1" });
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;co&quot;"));
});

test("the mock API takes thirty quotes a minute from a visitor, like the API", async () => {
  const quote = () => fetch(`${process.env.LURAN_API_BASE}/public/sites/${SECURE}/checkout/quote`, { method: "POST", headers: { "content-type": "application/json", "x-renderer-key": "k", "x-luran-client-ip": "198.51.100.9" }, body: JSON.stringify({ items: [{ offering_id: "off_agbada", qty: 1 }] }) });
  for (let i = 0; i < 30; i++) assert.equal((await quote()).status, 200);
  assert.equal((await quote()).status, 429);
});

test("an email address is required: without one nothing is sent", async () => {
  const first = await open();
  const { res, html } = await post(first.form, { values: { email: "" } });
  assert.equal(res.status, 422);
  assert.match(html, /id="e-email"/);
  assert.equal(shop.creates().length, 0);
});

// ---------------------------------------------------------------- when there is no quote

test("no quote, no Pay button: what was typed stays, Update total asks again, and only our words are shown", async () => {
  await configure();
  const first = await open();
  const cases: [() => Response, number, string][] = [
    [() => Response.json({ error: { code: "rate_limited", message: "UPSTREAM" } }, { status: 429, headers: { "retry-after": "30" } }), 429, CHECKOUT_COPY.rate_limited],
    [() => Response.json({ trace: "UPSTREAM" }, { status: 500 }), 502, CHECKOUT_COPY.quote_unavailable],
    [() => Response.json({ total_minor: 1 }), 502, CHECKOUT_COPY.quote_unavailable],
    [
      () => {
        throw new TypeError("fetch failed");
      },
      503,
      CHECKOUT_COPY.quote_unavailable,
    ],
  ];
  for (const [answer, status, message] of cases) {
    shop.stub.quote = answer;
    const { res, html, form } = await update(first.form, { delivery: ABUJA.id, discount_code: "SAVE10" });
    assert.equal(res.status, status, message);
    assert.ok(!hasPay(html), "nobody pays a total that is not shown");
    assert.ok(!html.includes('<table class="lines">'));
    assert.equal(form.total, "");
    assert.ok(notice(html).includes(message), notice(html));
    assert.ok(!html.includes("UPSTREAM"));
    assert.ok(html.includes('value="Adaeze Qwertyson"') && html.includes('value="SAVE10"'));
    assert.equal(hidden(html, "delivery"), ABUJA.id);
    assert.equal(form.key, first.form.key);
    assert.match(html, />Update total<\/button>/);
  }
  noSecretsOutside();
});

test("a quote that says the choice is gone: asked without it on the next press, not twice in one render", async () => {
  await configure();
  const first = await open();
  shop.stub.quote = () => Response.json({ error: { code: "unknown_delivery", message: "x" } }, { status: 422 });
  shop.calls.length = 0;
  const { res, html } = await update(first.form, { delivery: ABUJA.id });
  assert.equal(res.status, 422);
  assert.equal(shop.quotes().length, 1);
  assert.equal(notice(html), CHECKOUT_COPY.unknown_delivery);
  assert.equal(hidden(html, "delivery"), "");
  assert.ok(!hasPay(html));
});

test("a quote the shop cannot give at all is one message, no form", async () => {
  shop.stub.quote = () => Response.json({ error: { code: "payments_not_configured", message: "x" } }, { status: 409 });
  const { res, html } = await open();
  assert.equal(res.status, 409);
  assert.ok(!html.includes("<form"));
  shop.stub.quote = () => Response.json({ error: { code: "unknown_offering", message: "x" } }, { status: 422 });
  const gone = await open();
  assert.equal(gone.res.status, 422);
  assert.match(gone.html, /<h1>Your cart<\/h1>/);
});

test("without the visitor's address no quote is asked, and the page offers no payment", async () => {
  const res = await get(ITEMS, null);
  assert.equal(res.status, 400);
  assert.ok(!hasPay(await res.text()));
  assert.equal(shop.quotes().length, 0);
});

test("the renderer's own limit: the forty-first quote in a minute does not reach the API", async () => {
  shop.stub.quote = () => Response.json({ error: { code: "rate_limited", message: "x" } }, { status: 429 });
  for (let i = 0; i < 40; i++) assert.equal((await get()).status, 429);
  const res = await get();
  assert.equal(res.status, 429);
  assert.ok(res.headers.get("retry-after"));
  assert.equal(shop.quotes().length, 40);
});

test("delivery prices that need updating: said before anyone types their details, with no form to send", async () => {
  await configure({ delivery_zones: [], pickup_enabled: false, delivery_unavailable: true });
  const res = await get();
  const html = await res.text();
  assert.equal(res.status, 409);
  assert.ok(html.includes("delivery prices need updating"));
  assert.ok(!html.includes("<form"));
  for (const [k, v] of Object.entries(secureHeaders())) assert.equal(res.headers.get(k), v, k);
});
