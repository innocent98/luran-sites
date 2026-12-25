// Run: npx tsx --test src/parts/checkout.browser.test.ts      (needs a Chromium; skipped where none is installed)
// <luran-checkout>, the cart buttons and the return page in a real browser, under the exact bundle CSP. A tiny local server plays the
// renderer's /_luran/* endpoints; Paystack's host is intercepted by the browser context, so nothing leaves the machine, and the
// test asserts the page made no request outside its own origin except the one navigation to checkout.paystack.com.
// Timing: the return page's polling runs on the browser's fake clock (page.clock), so no assertion depends on wall-clock time.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { bundleHeaders } from "@/api/security-headers";
import { findChromium, launchBrowser } from "../qa/browser";
import { buildParts } from "../../scripts/build-parts";

const CHROME = { skip: findChromium() ? false : "no Chromium available" };
const REF = "lo-a29b7ef23a5b9269ffce367362627cfc";
const PAYSTACK = "https://checkout.paystack.com/62627cfc";

let browser: Browser;
let server: Server;
let origin = "";
let runtime = "";
let hash = "";

type Reply = { status?: number; body?: unknown; delayMs?: number; destroy?: boolean };
let products: Reply = {};
const contact: Reply = { body: { whatsapp: "2340000000001", address: null, geo: null } };
let configReply: Reply | null = null; // null: the renderer does not serve the flag yet (the default answer is not JSON)
let createReply: Reply = { status: 201, body: { authorization_url: PAYSTACK, reference: REF } };
let statusReplies: Reply[] = [];
let body = "";
const created: { body: Record<string, unknown>; headers: Record<string, string | string[] | undefined> }[] = [];
let statusHits = 0;
const order = (status: string, extra: Record<string, unknown> = {}) => ({ body: { order: { reference: REF, status, currency: "NGN", amount_minor: 3_250_000, items: [{ name: "Ankara shirt", qty: 2, unit_amount_minor: 1_500_000, line_amount_minor: 3_000_000 }, { name: "<img src=x onerror=alert(1)>", qty: 1, unit_amount_minor: 250_000, line_amount_minor: 250_000 }], paid_at: status === "paid" ? "2026-12-21T09:00:00+00:00" : null, ...extra } } });

const item = (id: string, name: string, price: { amount: number; currency: string } | null = { amount: 15000, currency: "NGN" }, available = true) => ({ id, name, description: null, price, imageUrl: null, category: null, available });
const SHOP = { items: [item("o1", "Ankara shirt"), item("o2", "<img src=x onerror=alert(1)>", { amount: 2500, currency: "NGN" }), item("o3", "Dollar mug", { amount: 10, currency: "USD" }), item("o4", "On request", null), item("o5", "Sold out", { amount: 5, currency: "NGN" }, false)] };

before(async () => {
  if (CHROME.skip) return;
  ({ code: runtime, hash } = await buildParts());
  browser = await launchBrowser();
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const send = async (r: Reply) => {
        if (r.destroy) return void req.socket.destroy();
        if (r.delayMs) await new Promise((x) => setTimeout(x, r.delayMs));
        res.writeHead(r.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(r.body ?? {}));
      };
      if (url.pathname === `/_luran/parts.${hash}.js`) return void res.writeHead(200, { "content-type": "text/javascript" }).end(runtime);
      if (url.pathname === "/_luran/data/products") return void send(products);
      if (url.pathname === "/_luran/data/contact") return void send(contact);
      if (url.pathname === "/_luran/checkout/config" && configReply) return void send(configReply);
      if (url.pathname === "/_luran/checkout" && req.method === "POST") {
        created.push({ body: JSON.parse(raw || "{}"), headers: req.headers });
        return void send(createReply);
      }
      if (url.pathname === "/_luran/checkout/status") {
        const r = statusReplies[Math.min(statusHits, statusReplies.length - 1)] ?? { status: 404, body: {} };
        statusHits++;
        return void send(r);
      }
      if (url.pathname === "/_luran/preview-bridge.js") return void res.writeHead(200, { "content-type": "text/javascript" }).end("");
      res.writeHead(200, { ...bundleHeaders(), ...(url.pathname === "/_luran/checkout/return" ? { "referrer-policy": "no-referrer" } : {}), "content-type": "text/html" });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body>${body}<script src="/_luran/parts.${hash}.js" defer></script></body></html>`);
    });
  });
  origin = `http://127.0.0.1:${await new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as AddressInfo).port)))}`;
});
after(async () => {
  await browser?.close();
  server?.close();
});

type Opened = { page: Page; ctx: BrowserContext; csp: string[]; popups: string[]; outside: string[]; paystack: string[] };
/** Open `html` as the body of `path`. `csp` and `popups` must stay empty; `outside` lists every request that left the page's own origin. */
async function open(html: string, opts: { init?: string; path?: string; clock?: boolean } = {}): Promise<Opened> {
  body = html;
  created.length = 0;
  statusHits = 0;
  const ctx = await browser.newContext();
  const paystack: string[] = [];
  await ctx.route("https://checkout.paystack.com/**", (r) => {
    paystack.push(r.request().url());
    return r.fulfill({ status: 200, contentType: "text/html", body: "<p>paystack</p>" });
  });
  const page = await ctx.newPage();
  const csp: string[] = [];
  const popups: string[] = [];
  const outside: string[] = [];
  page.on("console", (m) => /Content Security Policy|violates|Refused/i.test(m.text()) && csp.push(m.text()));
  page.on("dialog", (d) => {
    popups.push(d.message());
    void d.dismiss();
  });
  page.on("request", (r) => {
    if (!r.url().startsWith(origin) && !r.url().startsWith("data:")) outside.push(r.url());
  });
  if (opts.clock) {
    await page.clock.install();
    // Count the 3-second sleeps the page schedules, so a test moves the clock only once the next poll is really waiting on it.
    await page.addInitScript(`(()=>{const st=window.setTimeout;window.__sleeps=0;window.setTimeout=function(f,ms,...a){if(ms===3000)window.__sleeps++;return st.call(this,f,ms,...a)}})()`);
  }
  await page.addInitScript(`window.__v=[];document.addEventListener("securitypolicyviolation",e=>window.__v.push(e.effectiveDirective));`);
  if (opts.init) await page.addInitScript(opts.init);
  await page.goto(origin + (opts.path ?? "/"), { waitUntil: "load" });
  return { page, ctx, csp, popups, outside, paystack };
}
const seed = (items: { id: string; name: string; qty: number; price?: { amount: number; currency: string } }[]) => `if(!localStorage.getItem("luran-cart"))localStorage.setItem("luran-cart", ${JSON.stringify(JSON.stringify({ v: 1, items: items.map((i) => ({ price: { amount: 15000, currency: "NGN" }, ...i })) }))})`;
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("luran-cart") ?? "null") as { items: { id: string; qty: number; name: string }[] } | null);
const until = async (fn: () => boolean, what: string) => {
  for (let i = 0; i < 600; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
};
const BUYER = { name: "Ada Obi", phone: "+2348012345678", email: "ada@example.test", address: "12 Allen Avenue, Ikeja", note: "Call at the gate" };
async function fillBuyer(page: Page, b: Partial<typeof BUYER> = BUYER) {
  for (const [k, v] of Object.entries(b)) await page.fill(`luran-checkout [name=${k}]`, v);
}
const openCart = async (page: Page) => {
  await page.click("luran-checkout .lp-cart-btn");
  await page.waitForSelector("luran-checkout dialog[open]");
};
const close = async (o: Opened) => {
  await o.ctx.close();
};

// ---------------------------------------------------------------- a tenant's own "open cart" button
test("luran:open-cart opens one drawer (the first cart) and a removed cart stops listening", CHROME, async () => {
  const o = await open(`<luran-checkout id="a" label="First"></luran-checkout><luran-checkout id="b" label="Second"></luran-checkout>`, { init: seed([{ id: "o1", name: "Ankara shirt", qty: 1 }]) });
  const { page } = o;
  await page.waitForSelector("luran-checkout#b .lp-cart-btn");
  await page.evaluate(() => document.dispatchEvent(new Event("luran:open-cart")));
  await page.waitForSelector("luran-checkout#a dialog[open]");
  assert.equal(await page.locator("dialog[open]").count(), 1, "two drawers must not stack");
  await page.evaluate(() => (document.querySelector("luran-checkout#a dialog") as HTMLDialogElement).close());
  await page.evaluate(() => document.querySelector("luran-checkout#a")?.remove());
  await page.evaluate(() => document.dispatchEvent(new Event("luran:open-cart")));
  await page.waitForSelector("luran-checkout#b dialog[open]");
  assert.equal(await page.locator("dialog[open]").count(), 1, "the second cart answers once the first has left the page");
  // the page goes on working after the first cart left
  await page.evaluate(() => (document.querySelector("luran-checkout#b dialog") as HTMLDialogElement).close());
  await page.evaluate(() => document.querySelector("luran-checkout#b")?.remove());
  await page.evaluate(() => document.dispatchEvent(new Event("luran:open-cart")));
  assert.equal(await page.locator("dialog").count(), 0);
  assert.deepEqual(o.csp, []);
  await close(o);
});

// ---------------------------------------------------------------- the Idempotency-Key
const keyOf = (i: number) => created[i].headers["idempotency-key"] as string | undefined;
const payClick = (page: Page) => page.getByRole("button", { name: /^Pay/ }).click();

test("each submit carries a key; the same cart and details keep it, a change of cart or details starts a new one", CHROME, async () => {
  createReply = { status: 422, body: { error: { code: "payment_provider_error", message: "x" } } }; // stay on the page after each submit
  const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Ankara shirt", qty: 1 }]) });
  const { page } = o;
  await openCart(page);
  await fillBuyer(page);
  await payClick(page);
  await until(() => created.length === 1, "first post");
  await page.waitForFunction(() => !document.querySelector("luran-checkout .lp-pay")?.hasAttribute("disabled"));
  await payClick(page); // a retry of the same cart and details
  await until(() => created.length === 2, "second post");
  assert.match(keyOf(0) ?? "", /^[A-Za-z0-9\-_.:]{8,100}$/);
  assert.equal(keyOf(1), keyOf(0), "a retry of the same request reuses the key");
  await page.waitForFunction(() => !document.querySelector("luran-checkout .lp-pay")?.hasAttribute("disabled"));
  await page.fill("luran-checkout [name=note]", "Leave it with the guard"); // different details: the API does not compare them, so the key must change
  await payClick(page);
  await until(() => created.length === 3, "third post");
  assert.notEqual(keyOf(2), keyOf(0));
  await page.waitForFunction(() => !document.querySelector("luran-checkout .lp-pay")?.hasAttribute("disabled"));
  await page.locator("luran-checkout .lp-cart-line").first().getByRole("button", { name: /One more/ }).click(); // a different cart
  await payClick(page);
  await until(() => created.length === 4, "fourth post");
  assert.notEqual(keyOf(3), keyOf(2));
  assert.ok(!JSON.stringify(created.map((c) => c.body)).includes("idempotency"), "the key travels in a header, not in the body");
  createReply = { status: 201, body: { authorization_url: PAYSTACK, reference: REF } };
  await close(o);
});

test("checkout_in_progress: waits as told, sends the same request once more with the same key, then goes to Paystack", CHROME, async () => {
  const replies: Reply[] = [{ status: 409, body: { error: { code: "checkout_in_progress", message: "x", details: { retryAfterSeconds: 1 } } } }, { status: 201, body: { authorization_url: PAYSTACK, reference: REF } }];
  let n = 0;
  createReply = new Proxy({} as Reply, { get: (_t, k) => replies[Math.min(Math.max(n - 1, 0), replies.length - 1)][k as keyof Reply] }) as Reply;
  const origPush = created.push.bind(created);
  created.push = (...a) => ((n = origPush(...a)), n);
  try {
    const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Ankara shirt", qty: 1 }]) });
    await openCart(o.page);
    await fillBuyer(o.page);
    await payClick(o.page);
    await until(() => o.paystack.length > 0, "the redirect to Paystack");
    assert.equal(created.length, 2, "one original, one repeat");
    assert.equal(keyOf(1), keyOf(0));
    assert.deepEqual(o.csp, []);
    await close(o);
  } finally {
    created.push = Array.prototype.push;
    createReply = { status: 201, body: { authorization_url: PAYSTACK, reference: REF } };
  }
});

test("idempotency_key_reused: a new key, the request sent again once, and no endless loop", CHROME, async () => {
  const replies: Reply[] = [{ status: 422, body: { error: { code: "idempotency_key_reused", message: "Your cart changed. Please try paying again." } } }, { status: 201, body: { authorization_url: PAYSTACK, reference: REF } }];
  let n = 0;
  createReply = new Proxy({} as Reply, { get: (_t, k) => replies[Math.min(Math.max(n - 1, 0), replies.length - 1)][k as keyof Reply] }) as Reply;
  const origPush = created.push.bind(created);
  created.push = (...a) => ((n = origPush(...a)), n);
  try {
    const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Ankara shirt", qty: 1 }]) });
    await openCart(o.page);
    await fillBuyer(o.page);
    await payClick(o.page);
    await until(() => o.paystack.length > 0, "the redirect to Paystack");
    assert.equal(created.length, 2);
    assert.notEqual(keyOf(1), keyOf(0), "the refused key is not sent again");
    await close(o);
  } finally {
    created.push = Array.prototype.push;
    createReply = { status: 201, body: { authorization_url: PAYSTACK, reference: REF } };
  }
  // and when it keeps happening the buyer sees a plain message after one more try
  createReply = { status: 422, body: { error: { code: "idempotency_key_reused", message: "Your cart changed. Please try paying again." } } };
  const o2 = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Ankara shirt", qty: 1 }]) });
  await openCart(o2.page);
  await fillBuyer(o2.page);
  await payClick(o2.page);
  await until(() => created.length === 2, "one repeat only");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(created.length, 2, "never a third");
  assert.equal(o2.paystack.length, 0);
  assert.match((await o2.page.locator("luran-checkout .lp-msg").textContent()) ?? "", /cart changed|try paying again/i);
  createReply = { status: 201, body: { authorization_url: PAYSTACK, reference: REF } };
  await close(o2);
});

// ---------------------------------------------------------------- the shop can take payments (flag)
test("a shop that cannot take payments shows no cart button, drawer or Add to cart; the page still works", CHROME, async () => {
  products = { body: SHOP };
  configReply = { body: { enabled: false } };
  try {
    const o = await open(`<luran-checkout></luran-checkout><luran-products cta="checkout"></luran-products><p id="after">still here</p>`);
    await o.page.waitForSelector("luran-products li");
    assert.equal(await o.page.locator("luran-checkout").innerHTML(), "", "renders nothing");
    assert.equal(await o.page.locator("luran-products button.lp-cta").count(), 0, "no Add to cart");
    assert.equal(await o.page.locator("#after").textContent(), "still here");
    assert.deepEqual(o.csp, []);
    await close(o);
  } finally {
    configReply = null;
  }
});

test("flag true, or a renderer that does not serve it yet: the cart is there", CHROME, async () => {
  products = { body: SHOP };
  for (const reply of [{ body: { enabled: true } }, { status: 404, body: { error: { code: "not_found" } } }, null] as (Reply | null)[]) {
    configReply = reply;
    const o = await open(`<luran-checkout></luran-checkout><luran-products cta="checkout"></luran-products>`);
    await o.page.waitForSelector("luran-checkout .lp-cart-btn");
    await o.page.waitForSelector("luran-products li");
    assert.equal(await o.page.locator("luran-products button.lp-cta").count(), 3, JSON.stringify(reply));
    await close(o);
  }
  configReply = null;
});

// ---------------------------------------------------------------- the cart and the happy path
test("add to cart, change a quantity, pay: the exact request goes out and the browser is sent to Paystack, under the CSP", CHROME, async () => {
  products = { body: SHOP };
  createReply = { status: 201, body: { authorization_url: PAYSTACK, reference: REF } };
  const o = await open(`<luran-checkout label="Basket"></luran-checkout><luran-products cta="checkout"></luran-products>`);
  const { page } = o;
  await page.waitForSelector("luran-products li");
  assert.equal(await page.locator("luran-checkout .lp-cart-btn").textContent(), "Basket", "an empty cart shows no count");
  // only offerings that can be bought online get a button: not "on request", not sold out
  assert.equal(await page.locator("luran-products button.lp-cta").count(), 3);
  await page.locator("luran-products button.lp-cta").nth(0).click();
  await page.locator("luran-products button.lp-cta").nth(0).click();
  await page.locator("luran-products button.lp-cta").nth(1).click();
  assert.match((await page.locator("luran-checkout .lp-cart-btn").textContent()) ?? "", /Basket\s*\(3\)/);
  assert.equal(await page.locator("luran-products .lp-note").nth(0).textContent(), "Added to your cart.");
  await openCart(page);
  assert.equal(await page.locator("luran-checkout h2").textContent(), "Basket");
  assert.equal(await page.locator("luran-checkout .lp-cart-line").count(), 2);
  assert.equal(await page.locator("luran-checkout .lp-cart-line .lp-qty").first().inputValue(), "2");
  await page.locator("luran-checkout .lp-cart-line").first().getByRole("button", { name: /One more/ }).click();
  assert.equal(await page.locator("luran-checkout .lp-cart-line .lp-qty").first().inputValue(), "3");
  await page.locator("luran-checkout .lp-cart-line").first().getByRole("button", { name: /One less/ }).click();
  await fillBuyer(page);
  assert.match((await page.locator("luran-checkout .lp-small").first().textContent()) ?? "", /the shop confirms the final price/);
  assert.match((await page.locator("luran-checkout .lp-buyer .lp-small").textContent()) ?? "", /pay the shop directly, on Paystack/);
  await page.click("luran-checkout .lp-pay");
  await until(() => o.paystack.length === 1, "the redirect to Paystack");
  assert.equal(o.paystack[0], PAYSTACK);
  assert.equal(created.length, 1);
  assert.equal(created[0].headers["content-type"], "application/json");
  assert.deepEqual(created[0].body, { items: [{ offering_id: "o1", qty: 2 }, { offering_id: "o2", qty: 1 }], buyer: BUYER });
  assert.ok(!/price|amount|total|NGN|currency/i.test(JSON.stringify(created[0].body)), "no price leaves the browser");
  assert.deepEqual(o.outside, [PAYSTACK], "the one request outside this origin is the navigation to Paystack");
  assert.deepEqual(o.csp, []);
  assert.deepEqual(o.popups, []);
  await close(o);
});

test("offering names that look like markup are text everywhere: the page, the drawer, the cart store", CHROME, async () => {
  products = { body: SHOP };
  const o = await open(`<luran-checkout></luran-checkout><luran-products cta="checkout"></luran-products>`);
  const { page } = o;
  await page.waitForSelector("luran-products li");
  await page.locator("luran-products button.lp-cta").nth(1).click();
  await openCart(page);
  assert.equal(await page.locator("luran-checkout .lp-cart-name").textContent(), "<img src=x onerror=alert(1)>");
  assert.equal(await page.locator("luran-checkout img, luran-checkout script").count(), 0);
  assert.equal(await page.locator("luran-checkout .lp-cart-qty input").getAttribute("aria-label"), "Quantity of <img src=x onerror=alert(1)>");
  assert.equal((await stored(page))!.items[0].name, "<img src=x onerror=alert(1)>");
  await page.waitForTimeout(300);
  assert.deepEqual(o.popups, []);
  assert.deepEqual(o.csp, []);
  await close(o);
});

test("nothing to draw from: an empty or damaged cart is an empty drawer, and the page still works", CHROME, async () => {
  products = { status: 500 };
  for (const init of [undefined, `localStorage.setItem("luran-cart","{not json")`, `localStorage.setItem("luran-cart", JSON.stringify({items:[{id:"x y",name:"bad id",qty:1,price:{amount:1,currency:"NGN"}},{id:"z",name:"no price",qty:1}]}))`]) {
    const o = await open(`<luran-checkout></luran-checkout>`, { init });
    await openCart(o.page);
    assert.equal(await o.page.locator("luran-checkout .lp-cart-empty").isVisible(), true);
    assert.equal(await o.page.locator("luran-checkout form").isVisible(), false, "no buyer form for an empty cart");
    assert.equal(await o.page.locator("luran-checkout .lp-cart-btn").textContent(), "Cart");
    await close(o);
  }
});

test("quantity is clamped to 1..50 whatever is typed, and the stored cart agrees", CHROME, async () => {
  const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Shirt", qty: 3 }]) });
  const { page } = o;
  await openCart(page);
  const q = () => page.locator("luran-checkout .lp-qty");
  for (const [typed, want] of [["999", "50"], ["0", "1"], ["-5", "1"], ["7", "7"], ["2.9", "2"]] as const) {
    await q().fill(typed);
    await q().blur();
    assert.equal(await q().inputValue(), want, `typed ${typed}`);
    assert.equal((await stored(page))!.items[0].qty, Number(want));
  }
  await q().fill("50");
  await q().blur();
  assert.equal(await page.locator("luran-checkout .lp-step").nth(1).isDisabled(), true, "no + past 50");
  await q().fill("1");
  await q().blur();
  assert.equal(await page.locator("luran-checkout .lp-step").nth(0).isDisabled(), true, "no - below 1");
  await close(o);
});

test("the cart holds 40 lines: the 41st product is refused with words, and the 40 stay", CHROME, async () => {
  const forty = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, name: `Seeded ${i}`, qty: 1 }));
  products = { body: { items: [...forty.map((x) => item(x.id, x.name)).slice(0, 3), item("extra", "The 41st"), item("s0", "Seeded 0")] } };
  const o = await open(`<luran-checkout></luran-checkout><luran-products cta="checkout" limit="48"></luran-products>`, { init: seed(forty) });
  const { page } = o;
  await page.waitForSelector("luran-products li");
  await page.locator("luran-products li", { hasText: "The 41st" }).getByRole("button").click();
  assert.match((await page.locator("luran-products li", { hasText: "The 41st" }).locator(".lp-note").textContent()) ?? "", /cart is full \(40 different items/);
  assert.equal((await stored(page))!.items.length, 40);
  await page.locator("luran-products li", { hasText: "Seeded 0" }).first().getByRole("button").click();
  assert.equal((await stored(page))!.items.find((i) => i.id === "s0")!.qty, 2, "an offering already in the cart can still be added to");
  await close(o);
});

test("one currency: a second currency is refused with words and the cart is unchanged", CHROME, async () => {
  products = { body: SHOP };
  const o = await open(`<luran-checkout></luran-checkout><luran-products cta="checkout"></luran-products>`);
  const { page } = o;
  await page.waitForSelector("luran-products li");
  await page.locator("luran-products li", { hasText: "Ankara shirt" }).getByRole("button").click();
  await page.locator("luran-products li", { hasText: "Dollar mug" }).getByRole("button").click();
  assert.match((await page.locator("luran-products li", { hasText: "Dollar mug" }).locator(".lp-note").textContent()) ?? "", /only be paid in one currency/);
  assert.deepEqual((await stored(page))!.items.map((i) => i.id), ["o1"]);
  await close(o);
});

test("one cart for everything on the page: the count, the drawer and the WhatsApp link follow it", CHROME, async () => {
  products = { body: SHOP };
  const o = await open(`<luran-checkout label="Cart"></luran-checkout><luran-whatsapp message="Hello"></luran-whatsapp><luran-whatsapp cart="none"></luran-whatsapp><luran-products cta="checkout"></luran-products>`);
  const { page } = o;
  await page.waitForSelector("luran-products li");
  await page.waitForSelector("luran-whatsapp a");
  const hrefs = () => page.locator("luran-whatsapp a").evaluateAll((as) => as.map((a) => decodeURIComponent(a.getAttribute("href") ?? "")));
  assert.deepEqual(await hrefs(), ["https://wa.me/2340000000001?text=Hello", "https://wa.me/2340000000001"]);
  await page.locator("luran-products button.lp-cta").nth(0).click();
  await page.locator("luran-products button.lp-cta").nth(0).click();
  const [withCart, withoutCart] = await hrefs();
  assert.equal(withCart, "https://wa.me/2340000000001?text=Hello\nCart: 2 x Ankara shirt");
  assert.equal(withoutCart, "https://wa.me/2340000000001", "cart=\"none\" leaves the cart out");
  await close(o);
});

test("order on chat opens the widget with the cart in words and closes the drawer; WhatsApp is the other way", CHROME, async () => {
  products = { body: SHOP };
  const o = await open(`<luran-checkout></luran-checkout>`, { init: `${seed([{ id: "o1", name: "Ankara shirt", qty: 2 }, { id: "o2", name: "Cap", qty: 1 }])};window.Luran={open:(x)=>{window.__chat=x},isInitialized:()=>true}` });
  const { page } = o;
  await openCart(page);
  await page.getByRole("button", { name: "Order on chat" }).click();
  assert.deepEqual(await page.evaluate(() => (window as unknown as { __chat: unknown }).__chat), { prompt: "Hi, I'd like to order: 2 x Ankara shirt, 1 x Cap" });
  assert.equal(await page.locator("luran-checkout dialog[open]").count(), 0);
  await openCart(page);
  const wa = decodeURIComponent((await page.getByRole("link", { name: "Order on WhatsApp" }).getAttribute("href")) ?? "");
  assert.equal(wa, "https://wa.me/2340000000001?text=Hi, I'd like to order: 2 x Ankara shirt, 1 x Cap");
  await close(o);
});

// ---------------------------------------------------------------- paying
test("an empty or wrong form sends nothing and says what to fix in plain words", CHROME, async () => {
  const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
  const { page } = o;
  await openCart(page);
  await page.click("luran-checkout .lp-pay");
  const errs = () => page.locator("luran-checkout .lp-err").evaluateAll((e) => e.map((x) => x.textContent));
  assert.deepEqual(await errs(), ["Enter your name.", "Enter a phone number.", "Enter your email address. Paystack sends your receipt there.", "", ""]);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "name");
  assert.equal(await page.locator("luran-checkout .lp-msg").textContent(), "Please check the highlighted fields.");
  await fillBuyer(page, { name: "Ada", phone: "12", email: "nope" });
  await page.click("luran-checkout .lp-pay");
  assert.deepEqual(await errs(), ["", "Enter a phone number with 7 to 15 digits.", "Enter a valid email address.", "", ""]);
  assert.equal(created.length, 0, "nothing was sent");
  await close(o);
});

test("the redirect is validated: http, other hosts, javascript: and look-alikes never navigate, and say so", CHROME, async () => {
  const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
  const { page } = o;
  await openCart(page);
  await fillBuyer(page);
  const start = page.url();
  for (const bad of ["http://checkout.paystack.com/x", "https://evil.test/pay", "javascript:alert(1)", "https://checkout.paystack.com.evil.test/x", "https://checkout.paystack.com@evil.test/x", "//evil.test/x", "/relative", "", null]) {
    createReply = { status: 201, body: { authorization_url: bad, reference: REF } };
    const before = created.length;
    await page.click("luran-checkout .lp-pay");
    await until(() => created.length === before + 1, `the request for ${bad}`);
    await page.waitForFunction(() => /could not start the payment/.test(document.querySelector("luran-checkout .lp-msg")?.textContent ?? ""));
    assert.equal(page.url(), start, `${bad} must not navigate`);
    assert.equal(await page.locator("luran-checkout .lp-pay").isDisabled(), false, "and the buyer can try again");
    await page.evaluate(() => (document.querySelector("luran-checkout .lp-msg")!.textContent = ""));
  }
  assert.deepEqual(o.paystack, []);
  assert.deepEqual(o.outside, [], "nothing left this origin");
  assert.deepEqual(o.popups, []);
  await close(o);
});

test("the API's answers are shown as plain text: field errors, a shop that cannot take payments, limits, a dead network", CHROME, async () => {
  const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
  const { page } = o;
  await openCart(page);
  await fillBuyer(page);
  const msg = () => page.locator("luran-checkout .lp-msg").textContent();
  const pay = async (r: Reply) => {
    createReply = r;
    const n = created.length;
    await page.click("luran-checkout .lp-pay");
    if (!r.destroy) await until(() => created.length === n + 1, "the request");
    await page.waitForFunction(() => (document.querySelector("luran-checkout .lp-msg")?.textContent ?? "") !== "" && !/Starting/.test(document.querySelector("luran-checkout .lp-msg")?.textContent ?? ""));
  };
  await pay({ status: 422, body: { error: { code: "validation_failed", message: "x", details: { fields: { phone: "invalid", email: "required" } } } } });
  assert.equal(await msg(), "Please check the highlighted fields.");
  assert.equal(await page.locator("luran-checkout .lp-err").nth(1).textContent(), "Enter a phone number with 7 to 15 digits.");
  await page.evaluate(() => document.querySelectorAll("luran-checkout .lp-err").forEach((e) => (e.textContent = "")));
  await pay({ status: 422, body: { error: { code: "offering_unavailable", message: "<b>Birthday cake</b> is not available right now." } } });
  assert.equal(await msg(), "<b>Birthday cake</b> is not available right now.", "shown as text, tags and all");
  assert.equal(await page.locator("luran-checkout .lp-msg b").count(), 0);
  await pay({ status: 429, body: { error: { code: "rate_limited", message: "Too many attempts. Try again in a minute." } } });
  assert.equal(await msg(), "Too many attempts. Try again in a minute.");
  await pay({ status: 502, body: { detail: "Traceback" } });
  assert.equal(await msg(), "We could not start the payment just now. You have not been charged. Please try again in a minute.");
  await pay({ destroy: true });
  assert.match((await msg()) ?? "", /could not reach the shop/);
  assert.equal(await page.locator("luran-checkout .lp-pay").isDisabled(), false);
  await pay({ status: 409, body: { error: { code: "payments_not_configured", message: "This shop is not set up to take payments yet." } } });
  assert.equal(await msg(), "This shop is not set up to take payments yet.");
  assert.equal(await page.locator("luran-checkout .lp-pay").isDisabled(), true, "no more tries once the shop cannot take payments");
  assert.deepEqual(o.csp, []);
  await close(o);
});

test("one click makes one order: the button is off while the answer is awaited", CHROME, async () => {
  createReply = { status: 201, body: { authorization_url: PAYSTACK, reference: REF }, delayMs: 400 };
  const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
  const { page } = o;
  await openCart(page);
  await fillBuyer(page);
  await page.dblclick("luran-checkout .lp-pay");
  await until(() => o.paystack.length === 1, "the redirect");
  assert.equal(created.length, 1);
  await close(o);
});

test("in a preview nothing is sent", CHROME, async () => {
  const o = await open(`<luran-checkout></luran-checkout><script src="/_luran/preview-bridge.js" defer></script>`, { init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
  const { page } = o;
  await openCart(page);
  await fillBuyer(page);
  await page.click("luran-checkout .lp-pay");
  assert.match((await page.locator("luran-checkout .lp-msg").textContent()) ?? "", /switched off while you preview/);
  assert.equal(created.length, 0);
  await close(o);
});

// ---------------------------------------------------------------- the return page
const RETURN = `/_luran/checkout/return?reference=${REF}&trxref=${REF}`;
const html = `<main><luran-checkout-return>Checking your order…</luran-checkout-return></main><luran-checkout></luran-checkout>`;
/** Move the browser's clock by one poll interval and wait until the page has asked again. */
async function tick(page: Page, hits: number) {
  await page.waitForFunction((n) => (window as unknown as { __sleeps: number }).__sleeps >= n, hits - 1);
  await page.clock.runFor(3000);
  await until(() => statusHits >= hits, `poll ${hits}`);
}
const title = (page: Page) => page.locator("luran-checkout-return .lp-return-title").textContent();

test("return page: pending, then paid; the cart is emptied only now, and asking stops", CHROME, async () => {
  statusReplies = [order("pending"), order("pending"), order("paid")];
  const o = await open(html, { path: RETURN, clock: true, init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
  const { page } = o;
  await page.waitForSelector("luran-checkout-return .lp-return-title");
  assert.equal(await title(page), "Confirming your payment");
  assert.equal(statusHits, 1);
  assert.notEqual(await stored(page), null, "the cart is kept while unpaid");
  await tick(page, 2);
  assert.equal(await title(page), "Confirming your payment");
  await tick(page, 3);
  await page.waitForFunction(() => document.querySelector("luran-checkout-return .lp-return-title")?.textContent === "Payment received");
  assert.equal(await stored(page), null, "a paid order empties the cart");
  const text = (await page.locator("luran-checkout-return").textContent()) ?? "";
  assert.match(text, /Order total: .*32,500/, "the server's total, not one computed in the browser");
  assert.ok(text.includes(`Reference: ${REF}`));
  assert.ok(text.includes("<img src=x onerror=alert(1)>"), "item names are text");
  assert.equal(await page.locator("luran-checkout-return img").count(), 0);
  await page.clock.runFor(60_000);
  await page.waitForTimeout(100);
  assert.equal(statusHits, 3, "no more questions once the order is final");
  assert.equal(await page.locator("luran-checkout .lp-cart-btn").textContent(), "Cart", "the cart button on the page followed");
  assert.deepEqual(o.outside, []);
  assert.deepEqual(o.csp, []);
  assert.deepEqual(o.popups, []);
  await close(o);
});

for (const [status, headline, mustNot] of [
  ["failed", "The payment did not go through", /Payment received/],
  ["expired", "This payment window has closed", /Payment received/],
  ["mismatch", "We need to check your payment", /Payment received|Thank you/],
] as const) {
  test(`return page: ${status} says so, keeps the cart and stops asking`, CHROME, async () => {
    statusReplies = [order(status)];
    const o = await open(html, { path: RETURN, clock: true, init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
    const { page } = o;
    await page.waitForFunction((t) => document.querySelector("luran-checkout-return .lp-return-title")?.textContent === t, headline);
    const text = (await page.locator("luran-checkout-return").textContent()) ?? "";
    assert.doesNotMatch(text, mustNot);
    assert.ok(text.includes(`Reference: ${REF}`));
    assert.notEqual(await stored(page), null, "only a paid order empties the cart");
    if (status === "mismatch") assert.match(text, /The shop will contact you/);
    if (status === "failed") assert.match(text, /try again/);
    await page.clock.runFor(30_000);
    await page.waitForTimeout(100);
    assert.equal(statusHits, 1);
    await close(o);
  });
}

test("return page: still pending after 2 minutes stops, says what to do, and can be asked again", CHROME, async () => {
  statusReplies = [order("pending")];
  const o = await open(html, { path: RETURN, clock: true });
  const { page } = o;
  await page.waitForSelector("luran-checkout-return .lp-return-title");
  // Move the fake clock 3 s at a time, each time the page is waiting on its next sleep, until it gives up. The browser's clock also ticks
  // in real time, so the exact number of asks varies by one or two; the exact count is pinned in pay.test.ts. Here: about 40, then stop.
  const state = () => page.evaluate(() => [(window as unknown as { __sleeps: number }).__sleeps, document.querySelector("luran-checkout-return .lp-return-title")?.textContent] as const);
  for (let i = 0; i < 80; i++) {
    const [sleeps, headline] = await state();
    if (headline === "Still waiting for confirmation") break;
    if (sleeps >= statusHits) {
      const before = statusHits;
      await page.clock.runFor(3000);
      await until(() => statusHits > before || false, "the next ask").catch(() => undefined); // none when this was the last turn
    } else await new Promise((r) => setTimeout(r, 10));
  }
  await page.waitForFunction(() => document.querySelector("luran-checkout-return .lp-return-title")?.textContent === "Still waiting for confirmation");
  const asked = statusHits;
  assert.ok(asked >= 38 && asked <= 42, `about 40 asks in 2 minutes, got ${asked}`);
  const text = (await page.locator("luran-checkout-return").textContent()) ?? "";
  assert.match(text, /if you were charged, the shop will see your payment once it is confirmed/i);
  assert.ok(text.includes(REF));
  await page.clock.runFor(60_000);
  await page.waitForTimeout(100);
  assert.equal(statusHits, asked, "it stopped");
  statusReplies = [order("paid")];
  await page.getByRole("button", { name: "Check again" }).click();
  await page.waitForFunction(() => document.querySelector("luran-checkout-return .lp-return-title")?.textContent === "Payment received");
  assert.equal(statusHits, asked + 1);
  await close(o);
});

test("return page: an unknown order, a missing reference and a broken one ask once (or never) and say so", CHROME, async () => {
  statusReplies = [{ status: 404, body: { error: { code: "order_not_found", message: "No order with that reference." } } }];
  let o = await open(html, { path: RETURN, clock: true });
  await o.page.waitForFunction(() => document.querySelector("luran-checkout-return .lp-return-title")?.textContent === "We could not find that order");
  assert.equal(statusHits, 1);
  await o.page.clock.runFor(10_000);
  assert.equal(statusHits, 1);
  await close(o);
  o = await open(html, { path: "/_luran/checkout/return", clock: true });
  await o.page.waitForFunction(() => document.querySelector("luran-checkout-return .lp-return-title")?.textContent === "We could not find that order");
  assert.equal(statusHits, 0, "no reference: nothing is asked");
  await close(o);
  o = await open(html, { path: `/_luran/checkout/return?reference=${encodeURIComponent("<script>alert(1)</script>")}`, clock: true });
  await o.page.waitForFunction(() => document.querySelector("luran-checkout-return .lp-return-title")?.textContent === "We could not find that order");
  assert.equal(statusHits, 0, "a reference outside the alphabet is never sent anywhere");
  assert.equal(await o.page.locator("luran-checkout-return script").count(), 0);
  await close(o);
});

test("return page: a failed call is not final; it is asked again", CHROME, async () => {
  // (not a destroyed socket: Chromium retries those on its own, which would make the ask count depend on the browser)
  statusReplies = [{ status: 500, body: { detail: "boom" } }, { status: 503, body: {} }, { body: { not: "an order" } }, order("paid")];
  const o = await open(html, { path: RETURN, clock: true });
  await until(() => statusHits >= 1, "first ask");
  await tick(o.page, 2);
  await tick(o.page, 3);
  await tick(o.page, 4);
  await o.page.waitForFunction(() => document.querySelector("luran-checkout-return .lp-return-title")?.textContent === "Payment received");
  await close(o);
});

test("return page: the reference goes only to this site's status endpoint, never to another origin or into the page's links", CHROME, async () => {
  statusReplies = [order("paid")];
  const o = await open(html, { path: RETURN, clock: true });
  await o.page.waitForFunction(() => document.querySelector("luran-checkout-return .lp-return-title")?.textContent === "Payment received");
  assert.deepEqual(o.outside, []);
  const hrefs = await o.page.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  assert.ok(hrefs.every((h) => !h!.includes(REF)));
  assert.equal(await o.page.evaluate(() => document.referrer), "");
  await close(o);
});
