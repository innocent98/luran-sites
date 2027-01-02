// Run: npx tsx --test src/secure/order.test.ts
// The private order tracking page (`GET /_luran/order` on a secure host), against the mock Luran API: the emailed `?t=` link becomes a
// cookie, the page is read-only, and the token is never in a page, an address or a log.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { secureHeaders } from "./headers";
import { PUBLIC, SECURE, startShop, UUID_ITEM } from "./test-shop";

type Handler = (req: Request, ctx: { params: Promise<{ host: string }> }) => Promise<Response>;
let shop: Awaited<ReturnType<typeof startShop>>;
let GET: Handler;
before(async () => {
  shop = await startShop();
  ({ GET } = await import("@/app/lsb/secure-order/[host]/route"));
});
after(() => shop.stop());
beforeEach(() => shop.reset());

const IP = "203.0.113.9";
const TOKEN = "Ab0_-".repeat(8) + "xyz"; // 43 characters, the shape of `secrets.token_urlsafe(32)`
const COOKIE = "__Host-luran_order";

const get = (query = "", cookie: string | null = null, host = SECURE, extra: Record<string, string> = {}) =>
  GET(new Request(`https://${SECURE}/_luran/order${query}`, { headers: { "x-real-ip": IP, ...(cookie ? { cookie } : {}), ...extra } }), { params: Promise.resolve({ host }) }); // the route trusts the segment, not the URL
const withToken = (token = TOKEN) => get("", `${COOKIE}=${token}`);

const tracked = () => shop.calls.filter((c) => c.url.includes("/orders/track"));

/** A paid order made through the mock's checkout, with a tracking link for it. */
async function order(options: { item?: string; stage?: string; token?: string; expired?: boolean } = {}): Promise<string> {
  const res = await fetch(`${process.env.LURAN_API_BASE}/public/sites/${SECURE}/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-renderer-key": "k", "x-luran-client-ip": IP },
    body: JSON.stringify({ items: [{ offering_id: options.item ?? "off_agbada", qty: 2 }], buyer: { name: "Adaeze Qwertyson", phone: "08015550199", email: "adaeze.q@buyer.test" } }),
  });
  const { reference } = (await res.json()) as { reference: string };
  await shop.control("order", { reference, status: "paid", ...(options.stage ? { stage: options.stage } : {}) });
  await shop.control("order-link", { reference, token: options.token ?? TOKEN, expired: options.expired === true });
  shop.calls.length = 0;
  shop.logs.length = 0;
  return reference;
}

async function check(res: Response, status: number) {
  assert.equal(res.status, status);
  for (const [k, v] of Object.entries(secureHeaders())) assert.equal(res.headers.get(k), v, k);
  const html = await res.text();
  assert.ok(!/<script/i.test(html), "no script");
  assert.ok(!/<form/i.test(html), "no form, so nothing to forge");
  assert.ok(!html.includes(TOKEN), "the token is never written into a page");
  assert.ok(!html.includes("Adaeze") && !html.includes("buyer.test"), "no buyer detail");
  assert.ok(!shop.logs.join("\n").includes(TOKEN), "the token is never logged");
  return html;
}

test("swaps the token for a cookie and redirects", async () => {
  await order();
  for (const query of [`?t=${TOKEN}`, `?t=${TOKEN}&utm_source=mail`, `?t=${TOKEN}`]) {
    const res = await get(query);
    assert.equal(res.status, 303, query);
    assert.equal(res.headers.get("location"), "/_luran/order", "a clean address, with nothing of the query");
    assert.equal(res.headers.get("set-cookie"), `${COOKIE}=${TOKEN}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`);
    for (const [k, v] of Object.entries(secureHeaders())) assert.equal(res.headers.get(k), v, k);
    assert.equal(await res.text(), "");
  }
  assert.equal(shop.calls.length, 0, "a mail scanner that follows the link asks the API nothing and uses nothing up");
  assert.ok(!shop.logs.join("\n").includes(TOKEN));
});

test("a malformed token is a 404 page: no cookie, nothing asked about it", async () => {
  const bad = ["?t=", "?t=abc", `?t=${TOKEN}x`, `?t=${TOKEN.slice(1)}`, `?t=${TOKEN.slice(1)}%3B`, `?t=${TOKEN.slice(1)}%0d`, "?t=%22%3E%3Cscript%3E", `?t=${TOKEN}&t=${TOKEN}`, `?t=${"a".repeat(5000)}`];
  for (const query of bad) {
    const res = await get(query);
    assert.equal(res.headers.get("set-cookie"), null, query.slice(0, 40));
    assert.equal(res.headers.get("location"), null);
    const html = await check(res, 404);
    assert.ok(html.includes("This link is no longer valid."), query.slice(0, 40));
    assert.ok(html.length < 4000);
  }
  // Also when the browser already holds a good cookie: the broken link is what was asked for.
  assert.ok((await check(await get("?t=abc", `${COOKIE}=${TOKEN}`), 404)).includes("This link is no longer valid."));
  assert.equal(tracked().length, 0);
});

test("the page: stage, items, totals, reference and date, asked for with the token in the body only", async () => {
  const reference = await order();
  const html = await check(await get("", `other=1; ${COOKIE}=${TOKEN}; more=2`), 200);
  assert.ok(html.includes("<h1>Order received</h1>"));
  assert.ok(html.includes("The shop has your order."));
  assert.ok(html.includes("2 x Oba agbada in indigo adire"));
  assert.ok(html.includes("Order total") && html.includes("370,000"));
  assert.ok(html.includes(`Reference: ${reference}`));
  assert.match(html, /Paid on \d{1,2} [A-Z][a-z]+ \d{4}/);
  assert.ok(html.includes(`href="https://${PUBLIC}/"`), "the way back to the shop, leaving the cart alone");
  assert.ok(!html.includes("ordered=1"));
  assert.ok(!html.includes('http-equiv="refresh"'));

  const [call, ...rest] = tracked();
  assert.equal(rest.length, 0);
  assert.equal(call.method, "POST");
  assert.ok(call.url.endsWith(`/public/sites/${SECURE}/orders/track`), call.url);
  assert.ok(!call.url.includes(TOKEN), "not in an address: the API's access log would keep it");
  assert.deepEqual(JSON.parse(call.body), { token: TOKEN });
  assert.equal(call.headers["x-renderer-key"], "k");
  assert.equal(call.headers["x-luran-client-ip"], IP);
  assert.equal(call.headers["content-type"], "application/json");
});

test("each stage is said in plain words, and a cancelled order says nobody has been refunded by it", async () => {
  const words: [string, string, string][] = [
    ["received", "Order received", "The shop has your order."],
    ["packed", "Packed", "The shop has packed your order."],
    ["shipped", "Shipped", "Your order is on its way."],
    ["delivered", "Delivered", "The shop marked this order delivered."],
    ["cancelled", "Order cancelled", "Cancelling does not refund you by itself. The shop handles refunds."],
  ];
  for (const [stage, title, text] of words) {
    await shop.reset();
    await order({ stage });
    const html = await check(await withToken(), 200);
    assert.ok(html.includes(`<h1>${title}</h1>`), stage);
    assert.ok(html.includes(text), stage);
    assert.equal(/Updated on /.test(html), stage !== "received", stage);
  }
});

const answer = (over: Record<string, unknown> = {}) => ({
  order: {
    reference: "lo-0123456789abcdef",
    status: "paid",
    stage: "packed",
    stage_updated_at: "2026-12-31T09:00:00+00:00",
    paid_at: "2026-12-30T23:30:00+00:00",
    currency: "NGN",
    amount_minor: 34_000_000,
    discount_minor: 3_700_000,
    delivery_name: "Ikeja",
    delivery_fee_minor: 700_000,
    items: [{ name: "Agbada", qty: 2, unit_amount_minor: 18_500_000, line_amount_minor: 37_000_000 }],
    ...over,
  },
});

test("discount, delivery and dates are what the API says; a paid order with no stage yet is received", async () => {
  shop.stub.track = () => Response.json(answer({ stage: null, stage_updated_at: null }));
  const text = (await check(await withToken(), 200)).replace(/\u00a0/g, " ");
  assert.ok(text.includes("<tr><td>Discount</td><td>-NGN 37,000</td></tr>"));
  assert.ok(text.includes("<tr><td>Delivery: Ikeja</td><td>NGN 7,000</td></tr>"));
  assert.ok(text.includes(`<tr class="total"><td>Order total</td><td>NGN 340,000</td></tr>`));
  assert.ok(text.includes("<h1>Order received</h1>"));
  assert.ok(text.includes("Paid on 30 December 2026"));
});

test("an order the API does not call paid is never shown as on its way", async () => {
  for (const status of ["pending", "failed", "expired", "mismatch"]) {
    shop.stub.track = () => Response.json(answer({ status, stage: "shipped" }));
    const html = await check(await withToken(), 200);
    assert.ok(!html.includes("Shipped") && !html.includes("on its way"), status);
    assert.ok(html.includes("not confirmed as paid"), status);
  }
});

test("escapes item names", async () => {
  await order({ item: UUID_ITEM });
  const html = await check(await withToken(), 200);
  assert.ok(html.includes("2 x &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;cap&#39;"), "the name, as text");

  shop.stub.track = () => Response.json(answer({ delivery_name: `"><img src=x>`, items: [{ name: `</table><a href="https://evil.test">pay again</a>`, qty: 1, unit_amount_minor: 1, line_amount_minor: 1 }] }));
  const stubbed = await check(await withToken(), 200);
  assert.ok(!stubbed.includes("<img src=x") && !stubbed.includes('href="https://evil.test"'));
  assert.ok(stubbed.includes("&lt;img src=x&gt;") && stubbed.includes("&lt;a href=&quot;https://evil.test&quot;&gt;"));
});

test("anything of the buyer in the API's answer is dropped", async () => {
  shop.stub.track = () => Response.json(answer({ buyer_name: "Adaeze Qwertyson", buyer: { email: "adaeze.q@buyer.test" }, delivery_address: "1 Adaeze Close" }));
  await check(await withToken(), 200);
});

test("no cookie explains itself", async () => {
  const copy = "Open the link in your order email. If you just did, allow cookies for this page.";
  for (const cookie of [null, "", "other=1", `${COOKIE}=`, `${COOKIE}=short`, `${COOKIE}=${TOKEN}x`, `luran_order=${TOKEN}`, `__Host-luran_csrf=${TOKEN}`]) {
    const res = await get("", cookie);
    assert.equal(res.headers.get("set-cookie"), null);
    const html = await check(res, 200);
    assert.ok(html.includes(copy), String(cookie));
  }
  assert.equal(tracked().length, 0, "nothing to ask about");
});

test("unknown, expired and another shop's link say the same thing", async () => {
  const gone = async (res: Response) => {
    const html = await check(res, 404);
    assert.ok(html.includes("This link is no longer valid."));
    assert.ok(!html.includes("agbada") && !html.includes("lo-"));
    return html;
  };
  const unknown = await gone(await withToken("z".repeat(43)));
  await order({ expired: true });
  assert.equal(await gone(await withToken()), unknown);
  await shop.reset();
  await order();
  const elsewhere = await check(await get("", `${COOKIE}=${TOKEN}`, "law-firm--secure.sites.test"), 404);
  assert.ok(elsewhere.includes("This link is no longer valid.") && !elsewhere.includes("agbada"));
});

test("when the API cannot say, the buyer is asked to try again and is shown nothing", async () => {
  const cases: [() => Response, number][] = [
    [() => Response.json({ error: { code: "rate_limited", message: "x" } }, { status: 429, headers: { "retry-after": "30" } }), 429],
    [() => Response.json({ error: { code: "internal_error", message: `token ${TOKEN}` } }, { status: 500 }), 502],
    [() => Response.json(answer({ reference: "<b>" })), 502],
    [() => Response.json(answer({ stage: "lost" })), 502],
    // An API from before this shipped answers its own 404: that says nothing about the link.
    [() => Response.json({ error: { code: "not_found", message: "Unknown route." } }, { status: 404 }), 502],
    [() => new Response("<html>bad gateway</html>", { status: 502 }), 502],
    [
      () => {
        throw new TypeError(`fetch failed ${TOKEN}`);
      },
      503,
    ],
  ];
  for (const [stub, status] of cases) {
    shop.stub.track = stub;
    const res = await withToken();
    if (status === 429) assert.equal(res.headers.get("retry-after"), "30");
    const html = await check(res, status);
    assert.ok(html.includes("Please try again in a minute."), String(status));
    assert.ok(html.includes('href="/_luran/order"'), "try again, without the token");
    assert.ok(!html.includes("Agbada") && !html.includes("no longer valid"));
  }
});

test("a visitor who asks too often is told to wait, and the API is not asked", async () => {
  await order();
  for (let i = 0; i < 60; i++) await (await withToken()).text();
  shop.calls.length = 0;
  const res = await withToken();
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  await check(res, 429);
  assert.equal(tracked().length, 0);
});

test("the token goes to the API only with the operator's trusted address", async () => {
  await order();
  const res = await GET(new Request(`https://${SECURE}/_luran/order`, { headers: { cookie: `${COOKIE}=${TOKEN}`, "x-forwarded-for": IP } }), { params: Promise.resolve({ host: SECURE }) });
  await check(res, 400);
  assert.equal(tracked().length, 0);
});

test("offline shop still shows the order", async () => {
  const reference = await order();
  const client = await import("@/api/client");
  for (const state of ["unpublished", "suspended_abuse"]) {
    await shop.control("state", { slug: "store-fashion", state });
    client.clearGate();
    try {
      assert.equal((await get(`?t=${TOKEN}`)).status, 303, state);
      const html = await check(await withToken(), 200);
      assert.ok(html.includes(reference), state);
      assert.ok(html.includes("2 x Oba agbada in indigo adire"), state);
    } finally {
      await shop.control("state", { slug: "store-fashion", state: "published" });
      client.clearGate();
    }
  }
});

test("a public, unknown or broken host is served nothing: no page and no cookie", async () => {
  await order();
  for (const host of [PUBLIC, "secure.sites.test", "not a host"]) {
    for (const [query, cookie] of [[`?t=${TOKEN}`, null], ["", `${COOKIE}=${TOKEN}`]] as const) {
      const res = await get(query, cookie, host);
      assert.equal(res.status, 404, `${host} ${query}`);
      assert.equal(res.headers.get("set-cookie"), null);
    }
  }
  assert.equal((await get("", `${COOKIE}=${TOKEN}`, "nobody--secure.sites.test")).status, 404);
  assert.equal(tracked().length, 0);
});
