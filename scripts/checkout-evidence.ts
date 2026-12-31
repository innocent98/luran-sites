/**
 * Screenshots of the buyer's way through checkout on a bundle site, as the renderer serves it (docs/evidence/site-checkout-part/):
 * the cart drawer on the public address, the form and the return page on the secure address. It also checks that no page logged a
 * CSP violation, that nothing but fonts and images left the site's two addresses, and that there is no script on the secure one.
 * Needs the mock API on :4010 and `next dev -p 3100` against it (docs/sop/site-checkout-part.md, "Operate"). The mock API names
 * the secure address as https without a port, so this script carries that address to the dev server itself. Paystack is never
 * contacted: the redirect to it is noted and answered here.
 *   npx tsx scripts/checkout-evidence.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Route } from "playwright-core";
import { launchBrowser } from "../src/qa/browser";

const PORT = 3100;
const SITE = `http://store-fashion.localhost:${PORT}`;
const SECURE = "https://store-fashion--secure.localhost";
const MOCK = "http://127.0.0.1:4010/__mock";
const SIZES = [{ w: 360, h: 800 }, { w: 1280, h: 900 }];
const OUT = path.join(process.cwd(), "docs", "evidence", "site-checkout-part");
const BUYER = { name: "Ada Placeholder", phone: "+2348012345678", email: "ada@example.test", address: "12 Placeholder Avenue", note: "Call at the gate" };
const OUTSIDE_ALLOWED = /^(data:|https:\/\/(fonts\.(googleapis|gstatic)\.com|res\.cloudinary\.com|images\.unsplash\.com|cdn\.pixabay\.com)\/)/;

const mock = (p: string, body: unknown = {}) => fetch(`${MOCK}/${p}`, { method: "POST", body: JSON.stringify(body) });

async function main() {
  mkdirSync(OUT, { recursive: true });
  await mock("reset-orders");
  await mock("payments", { slug: "store-fashion", mode: "ok" });
  const browser = await launchBrowser();
  const notes: string[] = [];
  const problems: string[] = [];
  for (const { w, h } of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    let toPaystack = "";
    const carry = async (route: Route) => {
      const url = new URL(route.request().url());
      const res = await route.fetch({ url: `http://${url.hostname}:${PORT}${url.pathname}${url.search}`, maxRedirects: 0 });
      const location = res.headers()["location"] ?? "";
      if (location.startsWith("https://checkout.paystack.com/")) {
        toPaystack = location;
        return route.fulfill({ status: 200, contentType: "text/html", body: "<p>(Paystack is not contacted in this evidence run)</p>" });
      }
      return route.fulfill({ response: res });
    };
    await ctx.route(`${SECURE}/**`, carry);
    await ctx.route("https://checkout.paystack.com/**", (r) => r.abort());
    ctx.on("console", (m) => {
      if (/Content Security Policy|violates|Refused/i.test(m.text())) problems.push(`CSP ${w}: ${m.text()}`);
    });
    ctx.on("request", (r) => {
      const url = r.url();
      if (![SITE, SECURE].some((o) => url.startsWith(`${o}/`)) && !OUTSIDE_ALLOWED.test(url)) problems.push(`outside request ${w}: ${url}`);
      if (url.startsWith(SECURE) && r.resourceType() === "script") problems.push(`script on the secure address ${w}: ${url}`);
    });
    const page = await ctx.newPage();
    const shot = (name: string) => page.screenshot({ path: path.join(OUT, `${name}-${w}.png`), fullPage: name.startsWith("secure-") });

    // ---- the shop with two items in the cart
    await page.goto(`${SITE}/shop`, { waitUntil: "networkidle", timeout: 60000 });
    await page.waitForSelector("luran-products li button");
    const adds = page.locator("luran-products button.lp-cta");
    await adds.nth(0).click();
    await adds.nth(0).click();
    await adds.nth(1).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    const nav = page.locator(".nav-toggle");
    if (await nav.isVisible()) await nav.click(); // at 360 px the header's links, the cart included, sit behind the menu button
    await page.waitForTimeout(400);
    await shot("shop-cart-button");

    // ---- the drawer: the cart and one button, no form
    await page.locator("luran-checkout .lp-cart-btn:visible").first().click();
    await page.waitForSelector("luran-checkout dialog[open]");
    await page.waitForTimeout(300);
    await shot("drawer");

    // ---- the secure address: the form, a refused form, then Pay
    await page.click("luran-checkout .lp-pay");
    await page.waitForURL(`${SECURE}/_luran/checkout?items=*`, { timeout: 30000 });
    await page.waitForLoadState("networkidle");
    if (await page.locator("script").count()) problems.push(`a script element on the secure page ${w}`);
    await shot("secure-checkout");
    for (const [k, v] of Object.entries({ ...BUYER, phone: "12", email: "ada@example" })) await page.fill(`[name=${k}]`, v);
    await page.click("button[type=submit]");
    await page.waitForSelector(".field .error");
    await shot("secure-errors");
    await page.fill("[name=phone]", BUYER.phone);
    await page.fill("[name=email]", BUYER.email);
    await page.click("button[type=submit]");
    await page.waitForSelector("text=Paystack is not contacted", { timeout: 30000 });
    if (!toPaystack) throw new Error("Pay did not redirect to Paystack");
    const orders = (await (await fetch(`${MOCK}/orders`)).json()) as { reference: string }[];
    const reference = orders.at(-1)!.reference;
    notes.push(`${w}px: order made on the secure address, redirected to ${new URL(toPaystack).host}`);

    // ---- the return page on the secure address, in each state
    for (const status of ["pending", "failed", "expired", "mismatch", "paid"]) {
      await mock("order", { reference, status });
      await page.goto(`${SECURE}/_luran/checkout/return?reference=${reference}&trxref=${reference}`, { waitUntil: "load", timeout: 60000 });
      await shot(`secure-return-${status}`);
    }
    // ---- "Back to the shop" after payment empties the cart there. Under `next dev` that link drops the port (another origin, with a
    // cart of its own), so its path and mark are followed on the shop's address, where the cart is.
    const back = new URL((await page.getAttribute("a.button", "href"))!);
    const shop = await ctx.newPage();
    await shop.goto(`${SITE}/shop`, { waitUntil: "load" });
    const before = await shop.evaluate(() => localStorage.getItem("luran-cart"));
    await shop.goto(`${SITE}${back.pathname}${back.search}`, { waitUntil: "networkidle" });
    const after = await shop.evaluate(() => localStorage.getItem("luran-cart"));
    notes.push(`${w}px: the way back is ${back.search}; stored cart before ${before ? "has items" : "is empty"}, after ${after ? "has items" : "is empty"}`);
    if (!before || after) problems.push(`the cart was not emptied by the way back ${w}`);
    await shop.close();
    await page.goto(`${SECURE}/_luran/checkout/return?reference=lo-00000000000000000000000000000000`, { waitUntil: "load" });
    await shot("secure-return-missing");
    await ctx.close();
  }
  await browser.close();
  writeFileSync(path.join(OUT, "run-notes.txt"), [...notes, ...problems, `problems: ${problems.length}`].join("\n") + "\n");
  console.log([...notes, ...problems].join("\n"));
  if (problems.length) process.exit(1);
}
void main();
