// Run: npx tsx --test src/parts/parts.browser.test.ts      (needs a Chromium; skipped where none is installed)
// The parts runtime in a real browser, under the exact bundle CSP. The page and its data come from a tiny local server that
// mimics the renderer's /_luran/* endpoints; the runtime file is the one scripts/build-parts.ts makes from the sources.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser, Page } from "playwright-core";
import { bundleHeaders } from "@/api/security-headers";
import { findChromium, launchBrowser } from "../qa/browser";
import { buildParts } from "../../scripts/build-parts";

const CHROME = { skip: findChromium() ? false : "no Chromium available" };
const STARTED = "1700000000.AAAAAAAAAAAAAAAAAAAAAA"; // matches STARTED_AT_SHAPE

let browser: Browser;
let server: Server;
let origin = "";
let runtime = "";
let hash = "";

type Reply = { status?: number; body?: unknown };
let data: Record<string, Reply> = {};
let formReply: Reply = { status: 202, body: { message: "Thanks, got it." } };
let body = "";
const seen: { url: string; method: string; body: string }[] = [];

before(async () => {
  if (CHROME.skip) return;
  ({ code: runtime, hash } = await buildParts());
  browser = await launchBrowser();
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ url: req.url ?? "", method: req.method ?? "", body: raw });
      const json = (r: Reply) => res.writeHead(r.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(r.body ?? {}));
      if (url.pathname === `/_luran/parts.${hash}.js`) return void res.writeHead(200, { "content-type": "text/javascript" }).end(runtime);
      const d = /^\/_luran\/data\/(\w+)$/.exec(url.pathname);
      if (d) return json(data[d[1]] ?? { status: 404, body: {} });
      if (/^\/_luran\/forms\/[a-z0-9-]+\/start$/.test(url.pathname)) return json({ body: { startedAt: STARTED } });
      if (/^\/_luran\/forms\/[a-z0-9-]+$/.test(url.pathname) && req.method === "POST") return json(formReply);
      res.writeHead(200, { ...bundleHeaders(), "content-type": "text/html" });
      res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body>${body}<script src="/_luran/parts.${hash}.js" defer></script></body></html>`);
    });
  });
  origin = `http://127.0.0.1:${await new Promise<number>((r) => server.listen(0, "127.0.0.1", () => r((server.address() as AddressInfo).port)))}`;
});
after(async () => {
  await browser?.close();
  server?.close();
});

/** Open the page with `html` as its body; returns the page and the CSP violations it logged (must stay empty). */
async function open(html: string, init?: string): Promise<{ page: Page; csp: string[]; popups: string[] }> {
  body = html;
  seen.length = 0;
  const page = await browser.newPage();
  const csp: string[] = [];
  const popups: string[] = [];
  page.on("console", (m) => /Content Security Policy|violates/i.test(m.text()) && csp.push(m.text()));
  page.on("dialog", (d) => {
    popups.push(d.message());
    void d.dismiss();
  });
  if (init) await page.addInitScript(init);
  await page.goto(origin + "/", { waitUntil: "load" });
  return { page, csp, popups };
}
const settle = (page: Page) => page.waitForTimeout(400);

const PRODUCTS = {
  items: [
    { id: "o1", name: "Ankara shirt", description: "Cotton", price: { amount: 15000, currency: "NGN" }, imageUrl: "https://res.cloudinary.com/demo/a.jpg", category: "tops", available: true },
    { id: "o2", name: "<img src=x onerror=alert(1)>", description: "<script>alert(2)</script>", price: null, imageUrl: null, category: null, available: true },
    { id: "o3", name: "Sold out cap", description: null, price: { amount: 3000, currency: "NGN" }, imageUrl: null, category: null, available: false },
  ],
};

test("products renders offerings and a name that looks like markup as plain text", CHROME, async () => {
  data = { products: { body: PRODUCTS }, contact: { body: { whatsapp: "2340000000001", address: null, geo: null } } };
  const { page, csp, popups } = await open(`<luran-products cta="whatsapp"></luran-products>`);
  await page.waitForSelector("luran-products li");
  assert.equal(await page.locator("luran-products li").count(), 3);
  assert.equal(await page.locator("luran-products h3").nth(1).textContent(), "<img src=x onerror=alert(1)>");
  assert.equal(await page.locator("luran-products img[src='x']").count(), 0, "the name must not become an element");
  assert.equal(await page.locator("luran-products script").count(), 0);
  assert.match((await page.locator("luran-products .lp-price").first().textContent()) ?? "", /15,000/);
  assert.equal(await page.locator("luran-products a.lp-cta").count(), 2, "an unavailable item gets no order link");
  assert.match((await page.locator("luran-products a.lp-cta").first().getAttribute("href")) ?? "", /^https:\/\/wa\.me\/2340000000001\?text=/);
  await settle(page);
  assert.deepEqual(popups, []);
  assert.deepEqual(csp, []);
  await page.close();
});

test("products with no data renders nothing, and its limit is clamped", CHROME, async () => {
  data = { products: { status: 500, body: {} } };
  let r = await open(`<luran-products limit="9999" category="${"x".repeat(200)}"></luran-products>`);
  await settle(r.page);
  assert.equal(await r.page.locator("luran-products").evaluate((n) => n.childNodes.length), 0);
  const q = new URL(seen.find((s) => s.url.startsWith("/_luran/data/products"))!.url, "http://x").searchParams;
  assert.equal(q.get("limit"), "48");
  assert.equal(q.get("category")!.length, 60);
  await r.page.close();
  data = { products: { body: { items: [] } } };
  r = await open(`<luran-products limit="0"></luran-products>`);
  await settle(r.page);
  assert.equal(new URL(seen.find((s) => s.url.startsWith("/_luran/data/products"))!.url, "http://x").searchParams.get("limit"), "1");
  assert.equal(await r.page.locator("luran-products").evaluate((n) => n.childNodes.length), 0);
  await r.page.close();
});

test("an unknown luran-* element is inert", CHROME, async () => {
  data = {};
  const { page, popups } = await open(`<luran-evil onclick="alert(1)">hello</luran-evil><luran-evil2></luran-evil2>`);
  await settle(page);
  assert.equal(await page.evaluate(() => customElements.get("luran-evil")), undefined);
  assert.equal(await page.locator("luran-evil").evaluate((n) => n.childElementCount), 0);
  assert.equal(await page.locator("luran-evil").textContent(), "hello");
  assert.deepEqual(popups, []);
  assert.deepEqual(await page.evaluate(() => ["luran-form", "luran-products", "luran-checkout", "luran-checkout-return", "luran-whatsapp", "luran-chat", "luran-reviews", "luran-hours", "luran-map"].map((t) => !!customElements.get(t))), Array(9).fill(true));
  await page.close();
});

test("form: renders its fields, posts the entry, shows success; the honeypot field is present", CHROME, async () => {
  formReply = { status: 202, body: { message: "Thanks, got it." } };
  const { page, csp } = await open(`<luran-form name="enquiry" fields="name,email,message" submit="Send it"></luran-form>`);
  await page.waitForSelector("luran-form form");
  assert.equal(await page.locator("luran-form button").textContent(), "Send it");
  assert.equal(await page.locator("luran-form input[name=website]").count(), 1);
  await page.fill("luran-form [name=name]", "Ada");
  await page.fill("luran-form [name=email]", "ada@example.test");
  await page.fill("luran-form [name=message]", "<b>hi</b>");
  await page.click("luran-form button");
  await page.waitForFunction(() => document.querySelector("luran-form .lp-msg")?.textContent === "Thanks, got it.", undefined, { timeout: 8000 });
  const post = seen.find((s) => s.method === "POST")!;
  assert.match(post.url, /^\/_luran\/forms\/enquiry$/);
  const sent = JSON.parse(post.body);
  assert.deepEqual(sent.fields, { name: "Ada", email: "ada@example.test", message: "<b>hi</b>" });
  assert.equal(sent.startedAt, STARTED);
  assert.equal(sent.hp, "");
  assert.equal(sent.page, "/");
  assert.deepEqual(csp, []);
  await page.close();
});

test("form: the delivery address is a short textarea and is sent as `address`", CHROME, async () => {
  formReply = { status: 202, body: { message: "Thanks, got it." } };
  seen.length = 0;
  const { page, csp } = await open(`<luran-form name="order" fields="name,phone,address,message" submit="Order"></luran-form>`);
  await page.waitForSelector("luran-form form");
  const attrs = await page.locator("luran-form [name=address]").evaluate((n) => ({ tag: n.tagName, max: n.getAttribute("maxlength"), ac: n.getAttribute("autocomplete") }));
  assert.deepEqual(attrs, { tag: "TEXTAREA", max: "500", ac: "street-address" });
  assert.equal(await page.locator("luran-form label:has([name=address]) > span:first-child").textContent(), "Delivery address");
  await page.fill("luran-form [name=name]", "Ada");
  await page.fill("luran-form [name=phone]", "0801 234 5678");
  await page.fill("luran-form [name=address]", "12 Example Street\nIkeja, Lagos");
  await page.click("luran-form button");
  await page.waitForFunction(() => document.querySelector("luran-form .lp-msg")?.textContent === "Thanks, got it.", undefined, { timeout: 8000 });
  const sent = JSON.parse(seen.find((s) => s.method === "POST")!.body);
  assert.deepEqual(sent.fields, { name: "Ada", phone: "0801 234 5678", address: "12 Example Street\nIkeja, Lagos" });
  assert.deepEqual(csp, []);
  await page.close();
});

test("form: a 422 puts the error on its field and nothing is lost", CHROME, async () => {
  formReply = { status: 422, body: { error: { code: "validation_failed", details: { fields: { email: "invalid_email" } } } } };
  const { page } = await open(`<luran-form name="enquiry" fields="name,email"></luran-form>`);
  await page.waitForSelector("luran-form form");
  await page.fill("luran-form [name=name]", "Ada");
  await page.fill("luran-form [name=email]", "nope");
  await page.click("luran-form button");
  await page.waitForFunction(() => /valid email/.test(document.querySelector("luran-form .lp-err[id$='email-err']")?.textContent ?? ""), undefined, { timeout: 8000 });
  assert.equal(await page.inputValue("luran-form [name=name]"), "Ada");
  assert.equal(await page.locator("luran-form button").isDisabled(), false);
  await page.close();
});

test("form: a secret-like field or a bad key draws nothing", CHROME, async () => {
  const { page } = await open(`<luran-form id="a" name="enquiry" fields="name,password"></luran-form><luran-form id="b" name="Bad Key!"></luran-form><luran-form id="c" name="card-details"></luran-form><luran-form id="d" name="ok" fields="evil,onclick"></luran-form>`);
  await settle(page);
  for (const id of ["a", "b", "c", "d"]) assert.equal(await page.locator(`#${id}`).evaluate((n) => n.childNodes.length), 0, id);
  await page.close();
});

test("whatsapp: a wa.me link with the number, and nothing without one", CHROME, async () => {
  data = { contact: { body: { whatsapp: "+234 000 000 0001", address: null, geo: null } } };
  let r = await open(`<luran-whatsapp message="Hello there" label="Message us"></luran-whatsapp>`, `localStorage.setItem("luran-cart", JSON.stringify({items:[{name:"Cap",qty:2}]}))`);
  await r.page.waitForSelector("luran-whatsapp a");
  assert.equal(await r.page.locator("luran-whatsapp a").textContent(), "Message us");
  const href = (await r.page.locator("luran-whatsapp a").getAttribute("href"))!;
  assert.match(href, /^https:\/\/wa\.me\/2340000000001\?text=/);
  assert.equal(decodeURIComponent(href.split("text=")[1]), "Hello there\nCart: 2 x Cap");
  await r.page.close();
  data = { contact: { body: { whatsapp: null, address: null, geo: null } } };
  r = await open(`<luran-whatsapp message="Hello"></luran-whatsapp>`);
  await settle(r.page);
  assert.equal(await r.page.locator("luran-whatsapp").evaluate((n) => n.childNodes.length), 0);
  await r.page.close();
});

test("chat: opens the widget with the prompt, and falls back to WhatsApp when there is no widget", CHROME, async () => {
  data = { contact: { body: { whatsapp: "2340000000001", address: null, geo: null } } };
  let r = await open(`<luran-chat prompt="Do you deliver?" label="Ask us"></luran-chat>`, `window.__opened=[];window.Luran={open:(o)=>window.__opened.push(o)}`);
  await r.page.waitForSelector("luran-chat button");
  await r.page.click("luran-chat button");
  assert.deepEqual(await r.page.evaluate(() => (window as unknown as { __opened: unknown[] }).__opened), [{ prompt: "Do you deliver?" }]);
  await r.page.close();
  await r.page.close();
  r = await open(`<luran-chat prompt="Do you deliver?"></luran-chat>`, `window.__w=[];window.open=(u)=>{window.__w.push(u);return null};window.Luran={isInitialized:()=>false,open:()=>{throw new Error("must not be called")}}`);
  await r.page.waitForSelector("luran-chat button");
  await r.page.click("luran-chat button");
  assert.match(((await r.page.evaluate(() => (window as unknown as { __w: string[] }).__w)) as string[])[0], /^https:\/\/wa\.me\//, "a widget that never initialised is not a dead button");
  await r.page.close();
  r = await open(`<luran-chat prompt="Do you deliver?"></luran-chat>`, `window.__w=[];window.open=(u)=>{window.__w.push(u);return null}`);
  await r.page.waitForSelector("luran-chat button");
  await r.page.click("luran-chat button");
  assert.match(((await r.page.evaluate(() => (window as unknown as { __w: string[] }).__w)) as string[])[0], /^https:\/\/wa\.me\/2340000000001\?text=Do%20you%20deliver%3F$/);
  await r.page.close();
});

test("reviews: text only, limit clamped, nothing when empty", CHROME, async () => {
  data = { reviews: { body: { summary: null, items: [{ author: "<i>Ada</i>", text: "<img src=x onerror=alert(3)> great", rating: 5, date: null }, { author: "Bo", text: "ok", rating: null, date: null }] } } };
  let r = await open(`<luran-reviews limit="500"></luran-reviews>`);
  await r.page.waitForSelector("luran-reviews li");
  assert.equal(new URL(seen.find((s) => s.url.startsWith("/_luran/data/reviews"))!.url, "http://x").searchParams.get("limit"), "12");
  assert.equal(await r.page.locator("luran-reviews li").count(), 2);
  assert.equal(await r.page.locator("luran-reviews img, luran-reviews i").count(), 0);
  assert.equal(await r.page.locator("luran-reviews .lp-author").first().textContent(), "<i>Ada</i>");
  assert.deepEqual(r.popups, []);
  await r.page.close();
  data = { reviews: { body: { summary: null, items: [] } } };
  r = await open(`<luran-reviews></luran-reviews>`);
  await settle(r.page);
  assert.equal(await r.page.locator("luran-reviews").evaluate((n) => n.childNodes.length), 0);
  await r.page.close();
});

test("hours: the weekly lines and an open-now state; nothing without hours", CHROME, async () => {
  const weekly = (["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const).map((day) => ({ day, opens: "00:00", closes: "23:59" }));
  data = { hours: { body: { hours: { timezone: "Africa/Lagos", weekly, display: [{ days: "Mon - Sun", hours: "Open all day" }] } } } };
  let r = await open(`<luran-hours></luran-hours>`);
  await r.page.waitForSelector("luran-hours dl");
  assert.equal(await r.page.locator("luran-hours dt").textContent(), "Mon - Sun");
  assert.equal(await r.page.locator("luran-hours .lp-open").getAttribute("data-state"), "open");
  await r.page.close();
  data = { hours: { body: { hours: null } } };
  r = await open(`<luran-hours></luran-hours>`);
  await settle(r.page);
  assert.equal(await r.page.locator("luran-hours").evaluate((n) => n.childNodes.length), 0);
  await r.page.close();
});

test("map: an embed of the address under the allowed prefix, zoom clamped; nothing without an address", CHROME, async () => {
  data = { contact: { body: { whatsapp: null, address: "12 Allen Avenue, Ikeja", geo: null } } };
  let r = await open(`<luran-map zoom="99"></luran-map>`);
  await r.page.waitForSelector("luran-map iframe");
  const src = (await r.page.locator("luran-map iframe").getAttribute("src"))!;
  assert.ok(src.startsWith("https://www.google.com/maps/?q=12%20Allen%20Avenue%2C%20Ikeja&z=20&output=embed"), src);
  await r.page.close();
  data = { contact: { body: { whatsapp: null, address: null, geo: null } } };
  r = await open(`<luran-map></luran-map>`);
  await settle(r.page);
  assert.equal(await r.page.locator("luran-map").evaluate((n) => n.childNodes.length), 0);
  await r.page.close();
});

test("a cta=checkout product shows no button on a page without a <luran-checkout> to look at the cart in", CHROME, async () => {
  data = { products: { body: PRODUCTS } };
  const { page } = await open(`<luran-products cta="checkout"></luran-products>`);
  await page.waitForSelector("luran-products li");
  assert.equal(await page.locator("luran-products button").count(), 0);
  await page.close();
});

test("the return element does nothing outside the return page", CHROME, async () => {
  data = {};
  const { page } = await open(`<luran-checkout-return>placeholder</luran-checkout-return>`);
  await settle(page);
  assert.equal(await page.locator("luran-checkout-return").evaluate((n) => n.childNodes.length), 1, "left as the page had it");
  assert.equal(seen.filter((x) => x.url.includes("checkout")).length, 0, "and asks nothing");
  await page.close();
});

const NAV = `<header><luran-nav label="Site menu" breakpoint="800"><a href="/">Home</a><a href="/menu">Menu</a><a href="/contact">Contact</a><b>junk</b></luran-nav></header><main><p>x</p></main>`;

test("nav: a row of links on a wide screen, no button, junk children dropped", CHROME, async () => {
  data = {};
  const { page, csp, popups } = await open(NAV, "");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForSelector("luran-nav[data-mode]");
  assert.equal(await page.locator("luran-nav").getAttribute("data-mode"), "desktop");
  assert.equal(await page.locator("luran-nav .lp-nav-row a").count(), 3);
  assert.equal(await page.locator("luran-nav .lp-nav-btn").isVisible(), false);
  assert.equal(await page.locator("luran-nav b").count(), 0, "only links are kept");
  assert.equal(await page.locator("luran-nav .lp-nav-row a").first().getAttribute("aria-current"), "page");
  await settle(page);
  assert.deepEqual(popups, []);
  assert.deepEqual(csp, []);
  await page.close();
});

test("nav: on a phone the links collapse into a 44 px hamburger that opens a drawer, closes on Escape and on a link", CHROME, async () => {
  data = {};
  const { page, csp } = await open(NAV);
  await page.setViewportSize({ width: 360, height: 700 });
  await page.waitForSelector("luran-nav[data-mode='mobile']");
  assert.equal(await page.locator("luran-nav .lp-nav-row").isVisible(), false);
  const btn = page.locator("luran-nav .lp-nav-btn");
  const box = await btn.boundingBox();
  assert.ok(box && box.width >= 44 && box.height >= 44, "tap target is at least 44 px");
  assert.equal(await btn.getAttribute("aria-expanded"), "false");
  assert.equal(await btn.getAttribute("aria-label"), "Site menu");
  await btn.click();
  assert.equal(await btn.getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator("luran-nav dialog").evaluate((d: HTMLDialogElement) => d.open), true);
  assert.equal(await page.locator("luran-nav dialog a").count(), 3);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("luran-nav dialog").evaluate((d: HTMLDialogElement) => d.open), false);
  await page.waitForSelector("luran-nav .lp-nav-btn[aria-expanded='false']", { state: "attached" }); // the dialog's close event is queued
  await btn.click();
  await page.locator("luran-nav dialog a", { hasText: "Home" }).click();
  assert.equal(await page.locator("luran-nav dialog").evaluate((d: HTMLDialogElement) => d.open), false);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, "no sideways scroll");
  assert.deepEqual(csp, []);
  await page.close();
});

test("nav: growing the screen switches back to the row and closes an open drawer", CHROME, async () => {
  data = {};
  const { page } = await open(NAV);
  await page.setViewportSize({ width: 360, height: 700 });
  await page.waitForSelector("luran-nav[data-mode='mobile']");
  await page.locator("luran-nav .lp-nav-btn").click();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForSelector("luran-nav[data-mode='desktop']");
  assert.equal(await page.locator("luran-nav dialog").evaluate((d: HTMLDialogElement) => d.open), false);
  assert.equal(await page.locator("luran-nav .lp-nav-row").isVisible(), true);
  await page.close();
});
