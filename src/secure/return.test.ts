// Run: npx tsx --test "src/secure/*.test.ts"
// The page Paystack sends a buyer back to, against the mock Luran API: each state of an order, the reload that waits for one, and
// that only a paid order's link tells the shop to empty the cart.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { RETURN_COPY } from "@/parts/pay";
import { secureHeaders } from "./headers";
import { PUBLIC, SECURE, startShop } from "./test-shop";

type Handler = (req: Request, ctx: { params: Promise<{ host: string }> }) => Promise<Response>;
let shop: Awaited<ReturnType<typeof startShop>>;
let GET: Handler;
before(async () => {
  shop = await startShop();
  ({ GET } = await import("@/app/lsb/secure-return/[host]/route"));
});
after(() => shop.stop());
beforeEach(() => shop.reset());

const get = (query: string, host = SECURE, headers: Record<string, string> = { "x-real-ip": "203.0.113.9" }) => GET(new Request(`https://${SECURE}/_luran/checkout/return${query}`, { headers }), { params: Promise.resolve({ host }) }); // the route trusts the segment, not the URL

/** An order made the way the checkout page makes it (through the mock API). */
async function order(status?: string): Promise<string> {
  const res = await fetch(`${process.env.LURAN_API_BASE}/public/sites/${SECURE}/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-renderer-key": "k", "x-luran-client-ip": "203.0.113.9" },
    body: JSON.stringify({ items: [{ offering_id: "off_agbada", qty: 2 }], buyer: { name: "Adaeze Qwertyson", phone: "08015550199", email: "adaeze.q@buyer.test" } }),
  });
  const { reference } = (await res.json()) as { reference: string };
  if (status) await shop.control("order", { reference, status });
  shop.calls.length = 0;
  return reference;
}

const HOME = `href="https://${PUBLIC}/"`;
const EMPTY_CART = `https://${PUBLIC}/?ordered=1`;
const refresh = (html: string) => /<meta http-equiv="refresh" content="([^"]*)">/.exec(html)?.[1] ?? null;

async function check(res: Response, status: number) {
  assert.equal(res.status, status);
  for (const [k, v] of Object.entries(secureHeaders())) assert.equal(res.headers.get(k), v, k);
  const html = await res.text();
  assert.ok(!/<script/i.test(html));
  assert.ok(!html.includes("Adaeze") && !html.includes("buyer.test"), "no buyer detail on the return page");
  return html;
}

test("paid: thanks, the lines and total, and the one link that empties the cart", async () => {
  const ref = await order("paid");
  const html = await check(await get(`?reference=${ref}`), 200);
  assert.ok(html.includes(RETURN_COPY.paid.title));
  assert.ok(html.includes("2 x Oba agbada in indigo adire"));
  assert.ok(html.includes("370,000"));
  assert.ok(html.includes(ref));
  assert.ok(html.includes(`href="${EMPTY_CART}"`));
  assert.equal(refresh(html), null);
  const [call] = shop.calls.filter((c) => c.url.includes("/checkout/return"));
  assert.ok(call.url.endsWith(`/public/sites/${SECURE}/checkout/return?reference=${ref}`), call.url);
  assert.equal(call.headers["x-luran-client-ip"], "203.0.113.9");
  assert.ok(!shop.logs.join("\n").includes(ref));
});

test("an order with a discount and delivery shows both, as the API says them, above its total", async () => {
  const ref = await order("paid");
  const answer = { reference: ref, status: "paid", currency: "NGN", amount_minor: 34_000_000, items: [{ name: "Agbada", qty: 2, unit_amount_minor: 18_500_000, line_amount_minor: 37_000_000 }], discount_minor: 3_700_000, delivery_name: `<b>Ikeja</b>`, delivery_fee_minor: 700_000, paid_at: null };
  shop.stub.checkout = () => Response.json({ order: answer });
  const text = (await check(await get(`?reference=${ref}`), 200)).replace(/\u00a0/g, " ");
  assert.ok(text.includes("<tr><td>Discount</td><td>-NGN 37,000</td></tr>"), "discount");
  assert.ok(text.includes("<tr><td>Delivery: &lt;b&gt;Ikeja&lt;/b&gt;</td><td>NGN 7,000</td></tr>"), "delivery, as text");
  assert.ok(text.includes(`<tr class="total"><td>Order total</td><td>NGN 340,000</td></tr>`));
});

test("Paystack's own `trxref` names the order too", async () => {
  const ref = await order("paid");
  assert.ok((await check(await get(`?trxref=${ref}`), 200)).includes(RETURN_COPY.paid.title));
});

test("failed, expired and mismatch: said plainly, no reload, and the cart is left alone", async () => {
  for (const status of ["failed", "expired", "mismatch"] as const) {
    const html = await check(await get(`?reference=${await order(status)}`), 200);
    assert.ok(html.includes(RETURN_COPY[status].title), status);
    assert.ok(html.includes(HOME), status);
    assert.ok(!html.includes("ordered=1"), status);
    assert.equal(refresh(html), null, status);
    await shop.reset();
  }
});

test("pending reloads every 5 seconds, 12 times, then offers to check again", async () => {
  const ref = await order();
  let query = `?reference=${ref}`;
  for (let i = 1; i <= 12; i++) {
    const html = await check(await get(query), 200);
    assert.ok(html.includes(RETURN_COPY.pending.title));
    assert.ok(!html.includes("ordered=1"));
    assert.equal(refresh(html), `5;url=/_luran/checkout/return?reference=${ref}&amp;n=${i}`);
    query = `?reference=${ref}&n=${i}`;
    (globalThis as { __lsCheckoutLimits?: unknown }).__lsCheckoutLimits = undefined;
  }
  const last = await check(await get(query), 200);
  assert.equal(refresh(last), null);
  assert.ok(last.includes(RETURN_COPY.timeout.title));
  assert.ok(last.includes(`href="/_luran/checkout/return?reference=${ref}"`), "check again");
  assert.equal(refresh(await check(await get(`?reference=${ref}&n=999999999`), 200)), null);
  for (const junk of ["-1", "abc", "1.5", "%22%3E"]) assert.match(refresh(await check(await get(`?reference=${ref}&n=${junk}`), 200))!, /n=1$/, junk);
});

test("unknown: no such order, a broken reference, and another shop's order look the same", async () => {
  const ref = await order("paid");
  for (const q of ["?reference=lo-0000000000000000", "", "?reference=", "?reference=../../x", "?reference=%3Cscript%3E", `?reference=${"a".repeat(5000)}`]) {
    const html = await check(await get(q), 404);
    assert.ok(html.includes(RETURN_COPY.missing.title), q.slice(0, 40));
    assert.ok(html.length < 4000);
    assert.equal(refresh(html), null);
    assert.ok(!html.includes("ordered=1"));
  }
  assert.equal(shop.calls.filter((c) => c.url.includes("/checkout/return")).length, 1, "only the well-formed one is asked about");
  const elsewhere = await check(await get(`?reference=${ref}`, "law-firm--secure.sites.test"), 404);
  assert.ok(elsewhere.includes(RETURN_COPY.missing.title));
  assert.ok(!elsewhere.includes("agbada"));
});

test("unknown for now: the API cannot say, so the page says so and tries again", async () => {
  const ref = await order("paid");
  const cases: [() => Response, number][] = [
    [() => Response.json({ oops: 1 }, { status: 500 }), 502],
    [() => Response.json({ order: { status: "paid" } }), 502],
    [() => Response.json({ error: { code: "rate_limited", message: "x" } }, { status: 429 }), 429],
    [
      () => {
        throw new TypeError("fetch failed");
      },
      503,
    ],
  ];
  for (const [answer, status] of cases) {
    shop.stub.checkout = answer;
    const html = await check(await get(`?reference=${ref}&n=3`), status);
    assert.ok(html.includes("We could not check your order just now"));
    assert.equal(refresh(html), `5;url=/_luran/checkout/return?reference=${ref}&amp;n=4`);
    assert.ok(!html.includes(RETURN_COPY.paid.title) && !html.includes("ordered=1"));
  }
  const spent = await check(await get(`?reference=${ref}&n=12`), 503);
  assert.equal(refresh(spent), null);
});

test("a shop that went offline still tells the buyer what became of the order", async () => {
  const ref = await order("paid");
  await shop.control("state", { slug: "store-fashion", state: "unpublished" });
  try {
    const client = await import("@/api/client");
    client.clearGate();
    // The mock refuses checkout calls for an offline site, unlike the API; the answer is stubbed.
    shop.stub.checkout = () => Response.json({ order: { reference: ref, status: "paid", currency: "NGN", amount_minor: 100, items: [], paid_at: null } });
    const html = await check(await get(`?reference=${ref}`), 200);
    assert.ok(html.includes(RETURN_COPY.paid.title));
    assert.ok(html.includes(`href="${EMPTY_CART}"`));
    client.clearGate();
  } finally {
    await shop.control("state", { slug: "store-fashion", state: "published" });
  }
});

test("a public or unknown host has no return page", async () => {
  for (const host of [PUBLIC, "nobody--secure.sites.test", "not a host"]) assert.equal((await get("?reference=lo-abcdef12", host)).status, 404, host);
});
