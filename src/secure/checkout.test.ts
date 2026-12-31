// Run: npx tsx --test "src/secure/*.test.ts"
// The checkout page of the secure address, against the mock Luran API: what it shows, what it refuses, and that a buyer's details
// reach the API and nothing else (no log, no address).
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { CHECKOUT_COPY } from "@/api/checkout";
import { addLine, checkoutHref, emptyCart } from "@/parts/cart";
import { secureHeaders } from "./headers";
import { PUBLIC, SECURE, UUID_ITEM, startShop } from "./test-shop";

type Handler = (req: Request, ctx: { params: Promise<{ host: string }> }) => Promise<Response>;
let shop: Awaited<ReturnType<typeof startShop>>;
let GET: Handler;
let POST: Handler;
let submitCheckout: typeof import("./checkout").submitCheckout;
before(async () => {
  shop = await startShop();
  ({ GET, POST } = await import("@/app/lsb/secure-checkout/[host]/route"));
  ({ submitCheckout } = await import("./checkout"));
});
after(() => shop.stop());
beforeEach(() => shop.reset());

const ITEMS = `off_agbada:1,${UUID_ITEM}:2`;
const BUYER = { name: "Adaeze Qwertyson", phone: "+234 801 555 0199", email: "adaeze.q@buyer.test", address: "14 Marina Close\r\nLekki", note: "Ring the zebra bell" };
const SECRETS = ["Adaeze", "Qwertyson", "555 0199", "555%200199", "adaeze.q", "Marina", "zebra"];

const ctx = (host = SECURE) => ({ params: Promise.resolve({ host }) });
const VISITOR = { headers: { "x-real-ip": "203.0.113.7" } }; // the page asks the API for a quote, on the visitor's behalf
const get = (query: string, host = SECURE) => GET(new Request(`https://${SECURE}/_luran/checkout${query}`, VISITOR), ctx(host)); // the route trusts the segment, not the URL
const page = (items = ITEMS) => get(`?items=${items}`);
const field = (html: string, name: string) => new RegExp(`<input type="hidden" name="${name}" value="([^"]*)">`).exec(html)?.[1] ?? "";
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0];

/** A rendered form as a browser would hold it: its cookie and its hidden fields. */
async function open(items = ITEMS) {
  const res = await page(items);
  const html = await res.text();
  return formOf(res, html);
}
const formOf = (res: Response, html: string) => ({ cookie: cookieOf(res), csrf: field(html, "csrf"), key: field(html, "key"), items: field(html, "items"), total: field(html, "total"), currency: field(html, "currency") });
type Form = Awaited<ReturnType<typeof open>>;

type PostOpts = { headers?: Record<string, string | null>; values?: Record<string, string>; body?: string; ip?: string };
function request(form: Form, opts: PostOpts = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", origin: "null", "sec-fetch-site": "same-origin", cookie: form.cookie, "x-real-ip": opts.ip ?? "203.0.113.7" };
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    if (v === null) delete headers[k];
    else headers[k] = v;
  }
  const body = opts.body ?? new URLSearchParams({ items: form.items, total: form.total, currency: form.currency, csrf: form.csrf, key: form.key, ...BUYER, ...opts.values }).toString();
  return new Request(`https://${SECURE}/_luran/checkout`, { method: "POST", headers, body });
}
const post = (form: Form, opts: PostOpts = {}) => POST(request(form, opts), ctx());

const assertSecure = (r: Response) => {
  for (const [k, v] of Object.entries(secureHeaders())) assert.equal(r.headers.get(k), v, k);
};
const noSecretsOutside = (...also: string[]) => {
  const seen = [...shop.logs, ...shop.calls.map((c) => c.url), ...also].join("\n");
  for (const s of SECRETS) assert.ok(!seen.includes(s), `"${s}" left the request body`);
};

// ---------------------------------------------------------------- GET

test("the page shows the quote's names and prices, the form, and ties the form to a __Host- cookie", async () => {
  const res = await page();
  assert.equal(res.status, 200);
  assertSecure(res);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  const html = await res.text();
  assert.ok(html.includes("Oba agbada in indigo adire"));
  assert.ok(html.includes("185,000"));
  assert.ok(html.includes("190,000"), "185,000 + 2 x 2,500");
  assert.match(html, /<form method="post" action="\/_luran\/checkout">/);
  for (const name of ["name", "phone", "email", "address", "note"]) assert.match(html, new RegExp(`<(input|textarea)[^>]* name="${name}"`), name);
  assert.equal(field(html, "items"), ITEMS);
  assert.equal(field(html, "total"), "19000000", "what the buyer was shown, to compare at Pay");
  assert.equal(field(html, "currency"), "NGN");
  assert.match(field(html, "key"), /^[A-Za-z0-9\-_.:]{8,100}$/);
  const setCookie = res.headers.get("set-cookie")!;
  assert.equal(setCookie, `__Host-luran_csrf=${field(html, "csrf")}; Path=/; Max-Age=7200; HttpOnly; Secure; SameSite=Lax`);
  assert.ok(!/<script(?![^>]*&)/i.test(html), "no script");
  assert.ok(!/ style=| on[a-z]+=/i.test(html));
  assert.equal(shop.creates().length, 0, "looking costs nothing");
  const again = await open();
  assert.notEqual(again.csrf, field(html, "csrf"), "a token per rendered form");
  assert.notEqual(again.key, field(html, "key"));
});

test("the address the public page's drawer builds is one this page reads: ids and quantities as they were", async () => {
  const price = { amount: 1, currency: "NGN" };
  let cart = addLine(emptyCart(), { id: "off_agbada", name: "a", price }).cart;
  cart = addLine(cart, { id: UUID_ITEM, name: "b", price }, 2).cart;
  const res = await GET(new Request(checkoutHref(`https://${SECURE}/_luran/checkout`, cart), VISITOR), ctx());
  assert.equal(res.status, 200);
  assert.equal(field(await res.text(), "items"), ITEMS);
});

test("a hostile item name is text, and a price in the address changes nothing", async () => {
  const html = await (await get(`?items=${UUID_ITEM}:1&price=1&total=1&name=Free`)).text();
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;cap&#39;"));
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes("2,500"));
  assert.ok(!html.includes("Free"));
});

test("a broken, huge or other-shop cart is a plain message: no form, no cookie, never another shop's item", async () => {
  const forty = Array.from({ length: 41 }, () => "off_agbada:1").join(",");
  const bad = [
    "", "?items=", "?items", "?items=off_agbada", "?items=off_agbada:", "?items=:1", "?items=off_agbada:0", "?items=off_agbada:51", "?items=off_agbada:-1",
    "?items=off_agbada:1.5", "?items=off_agbada:01", "?items=off_agbada:1:1", "?items=off_agbada:1,", "?items=off_agbada:1;off_gown:1",
    "?items=../../etc:1", "?items=%3Cscript%3E:1", "?items=%00:1", "?items=%E0%A4%A:1", "?items=off_agbada:30,off_agbada:30",
    "?items=nothing:1", "?items=00000000-0000-4000-8000-000000000000:1", `?items=off_agbada:1,nothing:1`,
    `?items=${forty}`, `?items=${"a".repeat(100_000)}:1`, `?items=${"off_agbada:1,".repeat(20_000)}`, "?items=off_agbada:1&items=off_gown:1",
  ];
  for (const q of bad) {
    const res = await get(q);
    const label = q.slice(0, 60);
    assert.equal(res.status, 422, label);
    assertSecure(res);
    const html = await res.text();
    assert.match(html, /<h1>Your cart<\/h1>/, label);
    assert.ok(!html.includes("<form"), label);
    assert.ok(html.includes(`href="https://${PUBLIC}/"`), label);
    assert.equal(res.headers.get("set-cookie"), null, label);
    assert.ok(html.length < 4000, "nothing from the address is echoed");
  }
  assert.equal(shop.creates().length, 0);
});

test("an item that cannot be bought online says why", async () => {
  assert.ok((await (await get("?items=off_senator:1")).text()).includes("Senator two-piece in charcoal is not available right now."));
  const quote = await (await get("?items=off_quote:1")).text();
  assert.ok(quote.includes(CHECKOUT_COPY.not_purchasable));
  assert.ok(!quote.includes("<form"));
  assert.ok((await (await get("?items=off_agbada:1,off_dollar:1")).text()).includes("two currencies"));
});

test("an offline shop sells nothing; a public or unknown host has no checkout page", async () => {
  const off = await get("?items=off_agbada:1", "unpublished-demo--secure.sites.test");
  assert.equal(off.status, 503);
  assertSecure(off);
  assert.ok((await off.text()).includes("This shop is not taking orders right now"));
  for (const host of [PUBLIC, "nobody--secure.sites.test", "not a host"]) assert.equal((await get("?items=off_agbada:1", host)).status, 404, host);
});

test("when the API cannot say whose address this is, a page says to try again", async () => {
  const res = await get("?items=off_agbada:1", "down-demo--secure.sites.test");
  assert.equal(res.status, 503);
  assertSecure(res);
  assert.equal(res.headers.get("content-type"), "text/html; charset=utf-8");
  assert.ok((await res.text()).includes("Please try again in a minute."));
});

// ---------------------------------------------------------------- POST: the money path

test("a good form is a 303 to Paystack, priced by the server, with the visitor's address and an idempotency key", async () => {
  const form = await open();
  const res = await post(form, { values: { price: "1", amount_minor: "1", tenant_id: "other" } });
  assert.equal(res.status, 303);
  assertSecure(res);
  const location = res.headers.get("location")!;
  assert.match(location, /^https:\/\/checkout\.paystack\.com\/[0-9a-f]{8}$/);
  const [order] = await shop.orders();
  assert.equal(order.host, SECURE);
  assert.equal(order.amount_minor, 19_000_000);
  assert.deepEqual(order.buyer, { name: BUYER.name, phone: BUYER.phone, email: BUYER.email, address: "14 Marina Close\nLekki", note: BUYER.note });
  const [call] = shop.creates();
  assert.ok(call.url.endsWith(`/public/sites/${SECURE}/checkout`), call.url);
  assert.equal(call.headers["x-luran-client-ip"], "203.0.113.7");
  assert.equal(call.headers["x-renderer-key"], "k");
  assert.match(call.headers["idempotency-key"], /^[A-Za-z0-9\-_.:]{8,100}$/);
  assert.deepEqual(JSON.parse(call.body).items, [{ offering_id: "off_agbada", qty: 1 }, { offering_id: UUID_ITEM, qty: 2 }]);
  assert.equal(JSON.parse(call.body).expected_total_minor, 19_000_000, "the server's own sum, which the API checks");
  assert.equal(JSON.parse(call.body).expected_currency, "NGN", "and in the money the buyer was shown");
  noSecretsOutside(location, call.headers["idempotency-key"]);
});

test("a double click, and a replay, end at the same payment and one order", async () => {
  const form = await open();
  const [a, b] = await Promise.all([post(form), post(form)]);
  const c = await post(form);
  for (const r of [a, b, c]) assert.equal(r.status, 303);
  assert.equal(new Set([a, b, c].map((r) => r.headers.get("location"))).size, 1);
  assert.equal((await shop.orders()).length, 1);
});

test("going back and changing the details makes a new order with the new details", async () => {
  const form = await open();
  const first = await post(form);
  const second = await post(form, { values: { address: "2 New Street" } });
  assert.equal(second.status, 303);
  assert.notEqual(second.headers.get("location"), first.headers.get("location"));
  assert.deepEqual((await shop.orders()).map((o) => o.buyer.address), ["14 Marina Close\nLekki", "2 New Street"]);
});

test("`checkout_in_progress` (the other click is still with Paystack) is waited out with the same key", async () => {
  await shop.control("idempotency", { inProgressOnce: true });
  const form = await open();
  const waits: number[] = [];
  const res = await submitCheckout(request(form), SECURE, { sleep: async (ms) => void waits.push(ms) });
  assert.equal(res.status, 303);
  assert.deepEqual(waits, [3000], "longer than the API's 2 s: each try counts against the visitor's 6 a minute");
  const keys = shop.creates().map((c) => c.headers["idempotency-key"]);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
});

test("still in progress after two long waits: the form comes back with the same key, so pressing again cannot make a second order", async () => {
  const form = await open();
  shop.stub.checkout = () => Response.json({ error: { code: "checkout_in_progress", message: "x" } }, { status: 409, headers: { "retry-after": "1" } });
  const waits: number[] = [];
  const res = await submitCheckout(request(form), SECURE, { sleep: async (ms) => void waits.push(ms) });
  assert.equal(res.status, 409);
  assert.deepEqual(waits, [3000, 7000]);
  // A double click is two posts: 1 try for the first and 3 for the second, which leaves the visitor 2 of the API's 6 a minute.
  assert.equal(shop.creates().length, 3);
  const html = await res.text();
  assert.ok(html.includes(CHECKOUT_COPY.checkout_in_progress));
  assert.match(html, /Press Pay now again/, "the page does not update by itself");
  assert.equal(field(html, "key"), form.key);
});

test("a longer Retry-After from the API is honoured", async () => {
  const form = await open();
  shop.stub.checkout = () => Response.json({ error: { code: "checkout_in_progress", message: "x" } }, { status: 409, headers: { "retry-after": "10" } });
  const waits: number[] = [];
  await submitCheckout(request(form), SECURE, { sleep: async (ms) => void waits.push(ms) });
  assert.deepEqual(waits, [10_000, 10_000]);
});

// ---------------------------------------------------------------- POST: the price changed

const totalRow = (html: string) => /<tr class="total"><td>Total<\/td><td>([^<]*)<\/td>/.exec(html)?.[1] ?? "";

test("a price raised while the form was open: nothing is started, the new total is shown, and the next press pays it", async () => {
  const form = await open();
  shop.reprice("off_agbada", 200_000);
  const res = await post(form);
  assert.equal(res.status, 409);
  assertSecure(res);
  assert.equal((await shop.orders()).length, 0, "the buyer has not agreed to this total");
  assert.equal(JSON.parse(shop.creates()[0].body).expected_total_minor, 19_000_000, "the API was told what the buyer saw, and refused");
  const html = await res.text();
  assert.ok(html.includes(CHECKOUT_COPY.price_changed));
  assert.match(totalRow(html), /205,000/);
  assert.ok(html.includes('value="Adaeze Qwertyson"'));
  const next = formOf(res, html);
  assert.equal(next.total, "20500000");
  assert.equal(next.key, form.key);
  const paid = await post(next);
  assert.equal(paid.status, 303);
  assert.equal((await shop.orders())[0].amount_minor, 20_500_000);
});

test("a changed price is a new order: a new key, a new payment", async () => {
  const form = await open();
  const first = await post(form);
  shop.reprice("off_agbada", 200_000);
  const second = await post({ ...form, total: "20500000" });
  assert.equal(second.status, 303);
  assert.notEqual(second.headers.get("location"), first.headers.get("location"));
  const [a, b] = shop.creates().map((c) => c.headers["idempotency-key"]);
  assert.notEqual(a, b);
});

test("the posted total is only ever compared: altered, the API refuses it; missing or misshapen, nothing is sent", async () => {
  const form = await open();
  const unsendable: Record<string, string>[] = [{ total: "" }, { total: "19000000.0" }, { total: "1.9e7" }, { total: "-1" }, { currency: "" }, { currency: "naira" }];
  for (const values of unsendable) {
    const res = await post(form, { values });
    assert.equal(res.status, 409, JSON.stringify(values));
    assert.equal(field(await res.text(), "total"), "19000000");
  }
  assert.equal(shop.creates().length, 0);
  for (const values of [{ total: "1" }, { currency: "USD" }] as Record<string, string>[]) {
    const res = await post(form, { values });
    assert.equal(res.status, 409, JSON.stringify(values));
    const html = await res.text();
    assert.ok(html.includes(CHECKOUT_COPY.price_changed));
    assert.equal(field(html, "total"), "19000000");
  }
  assert.equal((await shop.orders()).length, 0);
});

test("a changed price is said together with field mistakes, and with a form that could not be checked", async () => {
  const form = await open();
  shop.reprice("off_agbada", 200_000);
  const mistakes = await (await post(form, { values: { name: "" } })).text();
  assert.ok(mistakes.includes(CHECKOUT_COPY.price_changed) && mistakes.includes("Enter your name."));
  const stale = await post(form, { headers: { cookie: null } });
  assert.equal(stale.status, 403);
  const html = await stale.text();
  assert.ok(html.includes("Allow cookies") && html.includes(CHECKOUT_COPY.price_changed));
  assert.equal(shop.creates().length, 0);
});

test("the price changed after the renderer read the catalogue: the API refuses, and the new total comes from the quote", async () => {
  const form = await open();
  shop.stub.beforeCheckout = () => shop.reprice("off_agbada", 200_000);
  const res = await post(form);
  assert.equal(res.status, 409);
  const html = await res.text();
  assert.ok(html.includes(CHECKOUT_COPY.price_changed));
  assert.match(totalRow(html), /205,000/);
  assert.equal(field(html, "total"), "20500000");
  assert.ok(html.includes('value="Adaeze Qwertyson"'));
  assert.equal((await shop.orders()).length, 0);
});

test("the API's `price_changed` while its quote still says the same total: told to wait a minute", async () => {
  const form = await open();
  shop.stub.checkout = () => Response.json({ error: { code: "price_changed", message: "UPSTREAM TEXT" } }, { status: 409 });
  const res = await post(form);
  assert.equal(res.status, 409);
  const html = await res.text();
  assert.match(html, /Your total changed/);
  assert.match(html, /Wait a minute/);
  const notice = /<p class="notice error" role="alert">([^<]*)<\/p>/.exec(html)?.[1] ?? "";
  assert.match(notice, /If you have already paid, do not pay again\./, "Pay would make a second order");
  assert.ok(notice.length <= 200, `${notice.length} characters`);
  assert.ok(!html.includes("UPSTREAM"));
  assert.equal(field(html, "total"), "19000000");
  assert.equal(field(html, "key"), form.key);
});

// ---------------------------------------------------------------- POST: refusals

test("a form posted from another site is refused before anything is read, and nothing of it is echoed", async () => {
  const form = await open();
  const foreign: NonNullable<PostOpts["headers"]>[] = [
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { "sec-fetch-site": "none" },
    { origin: "https://evil.example", "sec-fetch-site": null },
    { origin: `https://${PUBLIC}`, "sec-fetch-site": null },
    { origin: `http://${SECURE}` },
  ];
  for (const headers of foreign) {
    shop.calls.length = 0;
    const res = await post(form, { headers });
    assert.equal(res.status, 403, JSON.stringify(headers));
    assertSecure(res);
    assert.equal(res.headers.get("set-cookie"), null);
    const html = await res.text();
    assert.ok(!html.includes("<form"));
    for (const s of SECRETS) assert.ok(!html.includes(s), s);
    assert.equal(shop.creates().length, 0);
  }
});

let visitors = 0;
test("Origin equal, `null` or absent, with or without Sec-Fetch-Site, is accepted with a matching token", async () => {
  const own: NonNullable<PostOpts["headers"]>[] = [{ origin: `https://${SECURE}` }, { origin: "null", "sec-fetch-site": null }, { origin: null, "sec-fetch-site": null }, { origin: null }];
  for (const headers of own) {
    const res = await post(await open(), { headers, ip: `198.51.100.${++visitors}` });
    assert.equal(res.status, 303, JSON.stringify(headers));
  }
});

test("no cookie, or a token that does not match: told what to do, details kept, a fresh form, and no order", async () => {
  const form = await open();
  const other = await open();
  const cases: PostOpts[] = [
    { headers: { cookie: null } },
    { headers: { cookie: other.cookie } },
    { headers: { cookie: "__Host-luran_csrf=short" } },
    { values: { csrf: "" } },
    { values: { csrf: other.csrf } },
    { headers: { cookie: null }, values: { csrf: "" } },
  ];
  for (const opts of cases) {
    shop.calls.length = 0;
    const res = await post(form, opts);
    assert.equal(res.status, 403, JSON.stringify(opts));
    assertSecure(res);
    const html = await res.text();
    assert.match(html, /Allow cookies/);
    assert.match(html, /you have not been charged/i);
    assert.ok(html.includes('value="Adaeze Qwertyson"'));
    assert.ok(html.includes("14 Marina Close\nLekki</textarea>"));
    assert.equal(cookieOf(res), `__Host-luran_csrf=${field(html, "csrf")}`);
    assert.notEqual(field(html, "csrf"), form.csrf);
    assert.equal(shop.creates().length, 0);
    // With cookies working again, the form it came back with pays.
    const retry: Form = formOf(res, html);
    assert.equal((await post(retry)).status, 303);
    await shop.reset();
  }
});

test("not a form, too big, or unreadable: refused", async () => {
  const form = await open();
  const json = await post(form, { headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(json.status, 415);
  assertSecure(json);
  assert.equal((await post(form, { headers: { "content-type": "multipart/form-data; boundary=x" }, body: "--x--" })).status, 415);
  const big = await post(form, { values: { note: "n".repeat(17 * 1024) } });
  assert.equal(big.status, 413);
  assertSecure(big);
  assert.equal((await post(form, { headers: { "content-length": "999999" } })).status, 413);
  assert.equal((await post(form, { body: "%%%&=&items" })).status, 422);
  assert.equal(shop.creates().length, 0);
});

test("a cart altered in the form (another shop's item, too many, a bad quantity) never reaches the API", async () => {
  const form = await open();
  for (const items of ["", "nothing:1", "off_agbada:51", "off_senator:1", Array.from({ length: 41 }, () => "off_agbada:1").join(",")]) {
    const res = await post(form, { values: { items } });
    assert.equal(res.status, 422, items);
    assert.ok(!(await res.text()).includes("<form"), items);
  }
  assert.equal(shop.creates().length, 0);
});

test("field mistakes are shown beside the field, what was typed stays (as text), and nothing is sent", async () => {
  const form = await open();
  const res = await post(form, { values: { name: "", phone: "12", email: `"><script>x</script>`, note: "</textarea><script>y</script>" } });
  assert.equal(res.status, 422);
  assertSecure(res);
  const html = await res.text();
  for (const msg of ["Enter your name.", "Enter a phone number with 7 to 15 digits.", "Enter a valid email address."]) assert.ok(html.includes(msg), msg);
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes('value="12"'));
  assert.ok(html.includes("&lt;/textarea&gt;&lt;script&gt;y&lt;/script&gt;</textarea>"));
  assert.equal((html.match(/aria-invalid="true"/g) ?? []).length, 3);
  assert.equal(shop.creates().length, 0);
  noSecretsOutside();
});

test("the API's own field errors are shown the same way, with the key kept", async () => {
  const form = await open();
  shop.stub.checkout = () => Response.json({ error: { code: "validation_failed", message: "x", details: { fields: { phone: "too_long" } } } }, { status: 422 });
  const res = await post(form);
  assert.equal(res.status, 422);
  const html = await res.text();
  assert.ok(html.includes("That phone number is too long."));
  assert.ok(html.includes('value="Adaeze Qwertyson"'));
  assert.equal(field(html, "key"), form.key);
});

test("a shop that cannot take payments says so and offers no Pay button", async () => {
  await shop.control("payments", { slug: "store-fashion", mode: "not_configured" });
  const res = await post(await open());
  assert.equal(res.status, 409);
  const html = await res.text();
  assert.ok(html.includes(CHECKOUT_COPY.payments_not_configured));
  assert.ok(!html.includes("<form"));
});

test("the API's refusals keep the form and the details; only documented words are shown", async () => {
  const form = await open();
  const cases: [number, unknown, number, string][] = [
    [429, { error: { code: "rate_limited", message: "x" } }, 429, CHECKOUT_COPY.rate_limited],
    [502, { error: { code: "payment_provider_error", message: "x", details: { reason: "unreachable" } } }, 502, CHECKOUT_COPY.payment_provider_unreachable],
    [503, { error: { code: "payments_unavailable", message: "x" } }, 503, CHECKOUT_COPY.payments_unavailable],
    [500, { traceback: "SECRET-TRACE" }, 502, "We could not start the payment just now."],
    [201, { authorization_url: "https://evil.example/pay", reference: "lo-abcdef123456" }, 502, "We could not start the payment just now."],
    [201, { authorization_url: "https://checkout.paystack.com@evil.example/", reference: "lo-abcdef123456" }, 502, "We could not start the payment just now."],
  ];
  for (const [status, body, want, message] of cases) {
    shop.stub.checkout = () => Response.json(body, { status });
    const res = await post(form, { ip: `192.0.2.${status % 250}` });
    assert.equal(res.status, want, message);
    assert.equal(res.headers.get("location"), null);
    const html = await res.text();
    assert.ok(html.replaceAll("&#39;", "'").includes(message), message);
    assert.ok(!html.includes("SECRET-TRACE") && !html.includes("evil.example"));
    assert.ok(html.includes('value="adaeze.q@buyer.test"'));
    assert.equal(field(html, "key"), form.key);
  }
  noSecretsOutside();
});

test("an API that cannot be reached: nothing charged, details kept", async () => {
  const form = await open();
  shop.stub.checkout = () => {
    throw new TypeError("fetch failed");
  };
  const res = await post(form);
  assert.equal(res.status, 503);
  const html = await res.text();
  assert.ok(html.includes("You have not been charged"));
  assert.ok(html.includes('value="Adaeze Qwertyson"'));
  noSecretsOutside();
});

test("the renderer's own limit: the eleventh try in a minute does not reach the API", async () => {
  const form = await open();
  shop.stub.checkout = () => Response.json({ error: { code: "payments_unavailable", message: "x" } }, { status: 503 });
  for (let i = 0; i < 10; i++) assert.equal((await post(form)).status, 503);
  const res = await post(form);
  assert.equal(res.status, 429);
  assert.ok(res.headers.get("retry-after"));
  assert.equal(shop.creates().length, 10);
});

test("without the visitor's address (production), nothing is sent", async () => {
  const res = await post(await open(), { headers: { "x-real-ip": null } });
  assert.equal(res.status, 400);
  assert.ok((await res.text()).includes('value="Adaeze Qwertyson"'));
  assert.equal(shop.creates().length, 0);
});

test("a post to an offline shop or a public host sends nothing", async () => {
  const form = await open();
  for (const [host, want] of [["unpublished-demo--secure.sites.test", 503], [PUBLIC, 404]] as const) {
    const res = await POST(request(form, { headers: { origin: "null" } }), ctx(host));
    assert.equal(res.status, want, host);
  }
  assert.equal(shop.creates().length, 0);
});
