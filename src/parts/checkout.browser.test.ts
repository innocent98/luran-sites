// Run: npx tsx --test src/parts/checkout.browser.test.ts      (needs a Chromium; skipped where none is installed)
// <luran-checkout>, the cart buttons and the return page in a real browser, under the exact bundle CSP. A tiny local server plays the
// renderer's /_luran/* endpoints; every other host is stopped by the browser context (the secure checkout address is answered by a
// stub), so nothing leaves the machine, and the test asserts the only request outside the page's origin is the one navigation there.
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
const SECURE = "https://ankara--secure.sites.test/_luran/checkout";
const config = (checkout_url: unknown = SECURE): Reply => ({ body: { enabled: true, checkout_url } });

let browser: Browser;
let server: Server;
let origin = "";
let runtime = "";
let hash = "";

type Reply = { status?: number; body?: unknown; delayMs?: number; destroy?: boolean };
let products: Reply = {};
const contact: Reply = { body: { whatsapp: "2340000000001", address: null, geo: null } };
let configReply: Reply | null = config(); // null: no answer the part can read (the default page is not JSON)
let configHits = 0;
let statusReplies: Reply[] = [];
let body = "";
let posts = 0; // anything the page sends to this origin: the cart must send nothing
let statusHits = 0;
const order = (status: string, extra: Record<string, unknown> = {}) => ({ body: { order: { reference: REF, status, currency: "NGN", amount_minor: 3_250_000, items: [{ name: "Ankara shirt", qty: 2, unit_amount_minor: 1_500_000, line_amount_minor: 3_000_000 }, { name: "<img src=x onerror=alert(1)>", qty: 1, unit_amount_minor: 250_000, line_amount_minor: 250_000 }], paid_at: status === "paid" ? "2026-12-21T09:00:00+00:00" : null, ...extra } } });

const item = (id: string, name: string, price: { amount: number; currency: string } | null = { amount: 15000, currency: "NGN" }, available = true) => ({ id, name, description: null, price, imageUrl: null, category: null, available });
const SHOP = { items: [item("o1", "Ankara shirt"), item("o2", "<img src=x onerror=alert(1)>", { amount: 2500, currency: "NGN" }), item("o3", "Dollar mug", { amount: 10, currency: "USD" }), item("o4", "On request", null), item("o5", "Sold out", { amount: 5, currency: "NGN" }, false), item("o6", "Priced at nothing", { amount: 0, currency: "NGN" })] };

before(async () => {
  if (CHROME.skip) return;
  ({ code: runtime, hash } = await buildParts());
  browser = await launchBrowser();
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    req.resume();
    req.on("end", () => {
      const send = async (r: Reply) => {
        if (r.destroy) return void req.socket.destroy();
        if (r.delayMs) await new Promise((x) => setTimeout(x, r.delayMs));
        res.writeHead(r.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(r.body ?? {}));
      };
      if (url.pathname === `/_luran/parts.${hash}.js`) return void res.writeHead(200, { "content-type": "text/javascript" }).end(runtime);
      if (url.pathname === "/_luran/data/products") return void send(products);
      if (url.pathname === "/_luran/data/contact") return void send(contact);
      if (req.method !== "GET") posts++;
      if (url.pathname === "/_luran/checkout/config") configHits++;
      if (url.pathname === "/_luran/checkout/config" && configReply) return void send(configReply);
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

type Opened = { page: Page; ctx: BrowserContext; csp: string[]; popups: string[]; outside: string[]; checkout: string[] };
/** Open `html` as the body of `path`. `csp` and `popups` must stay empty; `outside` lists every request that left the page's own origin. */
async function open(html: string, opts: { init?: string; path?: string; clock?: boolean } = {}): Promise<Opened> {
  body = html;
  posts = 0;
  configHits = 0;
  statusHits = 0;
  const ctx = await browser.newContext();
  const checkout: string[] = [];
  // Routes are tried newest first: everything outside this origin is stopped, except the secure address, which a stub answers.
  await ctx.route((u) => !u.href.startsWith(origin), (r) => r.abort());
  await ctx.route((u) => u.host.endsWith("--secure.sites.test"), (r) => {
    checkout.push(r.request().url());
    return r.fulfill({ status: 200, contentType: "text/html", body: "<p>secure checkout</p>" });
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
  return { page, ctx, csp, popups, outside, checkout };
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
    configReply = config();
  }
});

test("flag true, or a renderer that does not serve it yet: the cart is there", CHROME, async () => {
  products = { body: SHOP };
  for (const reply of [config(), { status: 404, body: { error: { code: "not_found" } } }, null] as (Reply | null)[]) {
    configReply = reply;
    const o = await open(`<luran-checkout></luran-checkout><luran-products cta="checkout"></luran-products>`);
    await o.page.waitForSelector("luran-checkout .lp-cart-btn");
    await o.page.waitForSelector("luran-products li");
    assert.equal(await o.page.locator("luran-products button.lp-cta").count(), 3, JSON.stringify(reply));
    await close(o);
  }
  configReply = config();
});

test("enabled without a usable secure address is a shop that cannot take payments: no cart at all", CHROME, async () => {
  products = { body: SHOP };
  try {
    for (const url of [undefined, null, "", "http://ankara--secure.sites.test/_luran/checkout", "https://evil.test/_luran/checkout", "https://ankara--secure.sites.test/elsewhere", "javascript:alert(1)", "/_luran/checkout"]) {
      configReply = { body: { enabled: true, ...(url === undefined ? {} : { checkout_url: url }) } };
      const o = await open(`<luran-checkout></luran-checkout><luran-products cta="checkout"></luran-products>`);
      await o.page.waitForSelector("luran-products li");
      assert.equal(await o.page.locator("luran-checkout").innerHTML(), "", String(url));
      assert.equal(await o.page.locator("luran-products button.lp-cta").count(), 0, String(url));
      await close(o);
    }
  } finally {
    configReply = config();
  }
});

// ---------------------------------------------------------------- the cart and the happy path
test("add to cart, change a quantity, check out: the drawer asks for nothing and goes to the secure address with ids and quantities", CHROME, async () => {
  products = { body: SHOP };
  const o = await open(`<luran-checkout label="Basket"></luran-checkout><luran-products cta="checkout"></luran-products>`);
  const { page } = o;
  await page.waitForSelector("luran-products li");
  assert.equal(await page.locator("luran-checkout .lp-cart-btn").textContent(), "Basket", "an empty cart shows no count");
  // only offerings that can be bought online get a button: not "on request", not sold out, not priced at nothing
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
  // nothing about the buyer is asked on this page: no form, and the only inputs are the quantities
  assert.equal(await page.locator("luran-checkout form, luran-checkout textarea, luran-checkout [name]").count(), 0);
  assert.deepEqual(await page.locator("luran-checkout input").evaluateAll((i) => i.map((x) => x.className)), ["lp-qty", "lp-qty"]);
  assert.match((await page.locator("luran-checkout .lp-small").first().textContent()) ?? "", /the shop confirms the final price/);
  await page.getByRole("button", { name: "Checkout", exact: true }).click();
  await page.waitForURL(`${SECURE}?items=o1:2,o2:1`);
  assert.deepEqual(o.checkout, [`${SECURE}?items=o1:2,o2:1`]);
  assert.deepEqual(o.outside, o.checkout, "the one request outside this origin is the navigation to the secure address");
  assert.equal(posts, 0, "nothing was sent to this site");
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
    assert.equal(await o.page.locator("luran-checkout .lp-pay").isVisible(), false, "no Checkout button for an empty cart");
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

// ---------------------------------------------------------------- handing over to the secure address
const checkoutClick = (page: Page) => page.getByRole("button", { name: "Checkout", exact: true }).click();
const message = (page: Page) => page.locator("luran-checkout .lp-msg").textContent();

test("no answer about the address: the cart stays, Checkout says so and goes nowhere, and a later answer takes the buyer on", CHROME, async () => {
  configReply = { status: 503, body: {} };
  try {
    const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
    const { page } = o;
    const start = page.url();
    await openCart(page);
    await checkoutClick(page);
    await page.waitForFunction(() => /could not open the checkout/.test(document.querySelector("luran-checkout .lp-msg")?.textContent ?? ""));
    assert.equal(page.url(), start);
    assert.equal(configHits, 2, "asked again at the click, not remembered for the life of the page");
    configReply = config();
    await checkoutClick(page);
    await page.waitForURL(`${SECURE}?items=o1:1`);
    assert.equal(posts, 0);
    await close(o);
  } finally {
    configReply = config();
  }
});

test("a late answer is checked like the first: an address that is not a secure one is never followed", CHROME, async () => {
  configReply = { status: 503, body: {} };
  try {
    const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
    const { page } = o;
    const start = page.url();
    await openCart(page);
    for (const bad of ["https://evil.test/_luran/checkout", "https://ankara--secure.sites.test.evil.test/_luran/checkout", "https://ankara--secure.sites.test@evil.test/_luran/checkout", "javascript:alert(1)"]) {
      configReply = config(bad);
      await checkoutClick(page);
      await page.waitForFunction(() => /could not open the checkout/.test(document.querySelector("luran-checkout .lp-msg")?.textContent ?? ""));
      assert.equal(page.url(), start, bad);
      await page.evaluate(() => (document.querySelector("luran-checkout .lp-msg")!.textContent = ""));
    }
    assert.deepEqual(o.outside, [], "nothing left this origin");
    assert.deepEqual(o.popups, []);
    await close(o);
  } finally {
    configReply = config();
  }
});

test("back from the secure page (the back-forward cache): the drawer shows the cart as it now is", CHROME, async () => {
  const o = await open(`<luran-checkout></luran-checkout>`, { init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
  const { page } = o;
  await openCart(page);
  // emptied while this page was frozen, so no `storage` event reached it
  await page.evaluate(() => localStorage.removeItem("luran-cart"));
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  assert.equal(await page.locator("luran-checkout .lp-cart-line").count(), 0);
  assert.equal(await page.locator("luran-checkout .lp-cart-btn").textContent(), "Cart");
  await close(o);
});

test("in a preview the buyer is not taken anywhere", CHROME, async () => {
  const o = await open(`<luran-checkout></luran-checkout><script src="/_luran/preview-bridge.js" defer></script>`, { init: seed([{ id: "o1", name: "Shirt", qty: 1 }]) });
  const { page } = o;
  const start = page.url();
  await openCart(page);
  await checkoutClick(page);
  assert.match((await message(page)) ?? "", /switched off while you preview/);
  assert.equal(page.url(), start);
  assert.deepEqual(o.checkout, []);
  await close(o);
});

// ---------------------------------------------------------------- coming back from a paid order
test("?ordered=1 empties the cart once and leaves the address; the next cart survives a reload", CHROME, async () => {
  // no cart element on the page: the shop's home page may have none
  const o = await open(`<p>home</p>`, { path: "/?ordered=1&utm=x#top", init: `if(!sessionStorage.getItem("seeded")){sessionStorage.setItem("seeded","1");${seed([{ id: "o1", name: "Shirt", qty: 2 }])}}` });
  const { page } = o;
  await page.waitForFunction(() => !location.search.includes("ordered"));
  assert.equal(await stored(page), null);
  assert.equal(page.url(), `${origin}/?utm=x#top`, "only the mark is removed");
  await page.evaluate(() => localStorage.setItem("luran-cart", JSON.stringify({ v: 1, items: [{ id: "o2", name: "Cap", qty: 1, price: { amount: 1, currency: "NGN" } }] })));
  await page.reload({ waitUntil: "load" });
  assert.equal((await stored(page))!.items.length, 1);
  assert.deepEqual(o.csp, []);
  await close(o);
});

test("the cart button is drawn already empty after ?ordered=1; any other value changes nothing", CHROME, async () => {
  let o = await open(`<luran-checkout></luran-checkout>`, { path: "/?ordered=1", init: seed([{ id: "o1", name: "Shirt", qty: 2 }]) });
  await o.page.waitForSelector("luran-checkout .lp-cart-btn");
  assert.equal(await o.page.locator("luran-checkout .lp-cart-btn").textContent(), "Cart");
  await close(o);
  for (const path of ["/", "/?ordered=0", "/?ordered=", "/?preordered=1"]) {
    o = await open(`<luran-checkout></luran-checkout>`, { path, init: seed([{ id: "o1", name: "Shirt", qty: 2 }]) });
    await o.page.waitForSelector("luran-checkout .lp-cart-btn");
    assert.equal((await stored(o.page))!.items[0].qty, 2, path);
    assert.equal(o.page.url(), origin + path);
    await close(o);
  }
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

test("a shop with buyer sign-in has \"Your account\" in the drawer; one without, or with an odd address, does not", CHROME, async () => {
  products = { body: SHOP };
  const account = "https://ankara--secure.sites.test/_luran/account";
  try {
    for (const [account_url, links] of [[account, 1], [null, 0], ["https://evil.test/_luran/account", 0], ["javascript:alert(1)", 0]] as const) {
      configReply = { body: { enabled: true, checkout_url: SECURE, account_url } };
      const o = await open(`<luran-checkout></luran-checkout>`);
      await o.page.waitForSelector("luran-checkout .lp-cart-btn");
      await openCart(o.page);
      const link = o.page.locator("luran-checkout a", { hasText: "Your account" });
      assert.equal(await link.count(), links, String(account_url));
      if (links) assert.equal(await link.getAttribute("href"), account);
      assert.deepEqual(o.csp, []);
      assert.equal(posts, 0);
      await close(o);
    }
  } finally {
    configReply = config();
  }
});
