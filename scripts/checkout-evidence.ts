/**
 * Screenshots of the cart drawer and the return page states on a bundle site, as the renderer serves them
 * (docs/evidence/site-checkout-part/), plus a check that no page logged a CSP violation and that the only request that left the
 * site's own origin was the navigation to Paystack (which this script answers itself: no Paystack is ever contacted).
 * Needs the mock API on :4010 and `next dev -p 3100` against it (docs/sop/site-checkout-part.md, "Operate").
 *   npx tsx scripts/checkout-evidence.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser } from "../src/qa/browser";

const SITE = "http://store-fashion.localhost:3100";
const MOCK = "http://127.0.0.1:4010/__mock";
const SIZES = [{ w: 360, h: 800 }, { w: 1280, h: 900 }];
const OUT = path.join(process.cwd(), "docs", "evidence", "site-checkout-part");
const BUYER = { name: "Ada Obi", phone: "+2348012345678", email: "ada@example.test", address: "12 Allen Avenue, Ikeja", note: "Call at the gate" };

const mock = (p: string, body: unknown = {}) => fetch(`${MOCK}/${p}`, { method: "POST", body: JSON.stringify(body) });

async function main() {
  mkdirSync(OUT, { recursive: true });
  await mock("reset-orders");
  const browser = await launchBrowser();
  const notes: string[] = [];
  let problems = 0;
  for (const { w, h } of SIZES) {
    // The renderer lets one visitor ask for an order 60 times a minute; the 2-minute page above uses most of it, so each size starts fresh.
    if (w !== SIZES[0].w) await new Promise((r) => setTimeout(r, 65_000));
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const outside: string[] = [];
    await ctx.route("https://checkout.paystack.com/**", (r) => {
      outside.push(r.request().url());
      return r.fulfill({ status: 200, contentType: "text/html", body: "<p>(Paystack is not contacted in this evidence run)</p>" });
    });
    const page = await ctx.newPage();
    page.on("console", (m) => {
      if (/Content Security Policy|violates|Refused/i.test(m.text())) {
        problems++;
        console.error(`CSP ${w}: ${m.text()}`);
      }
    });
    page.on("request", (r) => {
      if (!r.url().startsWith(SITE) && !r.url().startsWith("data:") && !/fonts\.(googleapis|gstatic)\.com/.test(r.url()) && !r.url().startsWith("https://checkout.paystack.com/")) {
        problems++;
        console.error(`outside request ${w}: ${r.url()}`);
      }
    });
    let reference = "";
    // Read the reference from the answer before the page navigates away (the browser then drops the body).
    await page.route(`${SITE}/_luran/checkout`, async (route) => {
      const res = await route.fetch();
      if (res.status() === 201) reference = ((await res.json()) as { reference: string }).reference;
      await route.fulfill({ response: res });
    });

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
    await page.screenshot({ path: path.join(OUT, `shop-cart-button-${w}.png`) });

    // ---- the drawer (opened from the header's cart button, the way a shopper does)
    await page.locator("luran-checkout .lp-cart-btn:visible").first().click();
    await page.waitForSelector("luran-checkout dialog[open]");
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, `drawer-${w}.png`) });
    await page.click("luran-checkout .lp-pay");
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(OUT, `drawer-errors-${w}.png`) });
    for (const [k, v] of Object.entries(BUYER)) await page.fill(`luran-checkout [name=${k}]`, v);
    await page.screenshot({ path: path.join(OUT, `drawer-filled-${w}.png`) });
    await page.click("luran-checkout .lp-pay");
    await page.waitForFunction(() => location.hostname === "checkout.paystack.com", undefined, { timeout: 15000 });
    if (!reference) throw new Error("no reference came back from POST /_luran/checkout");
    notes.push(`${w}px: checkout created ${reference.slice(0, 7)}..., browser sent to ${new URL(page.url()).host}`);

    // ---- the return page, in each state
    const states: [string, string][] = [["pending", "pending"], ["paid", "paid"], ["failed", "failed"], ["expired", "expired"], ["mismatch", "mismatch"]];
    for (const [name, status] of states) {
      await mock("order", { reference, status });
      const rp = await ctx.newPage();
      await rp.addInitScript(`if(!localStorage.getItem("luran-cart"))localStorage.setItem("luran-cart", ${JSON.stringify(JSON.stringify({ v: 1, items: [{ id: "off_agbada", name: "Oba agbada in indigo adire", qty: 1, price: { amount: 185000, currency: "NGN" } }] }))})`);
      rp.on("console", (m) => /Content Security Policy|violates|Refused/i.test(m.text()) && problems++ && console.error(`CSP return ${name}: ${m.text()}`));
      const res = await rp.goto(`${SITE}/_luran/checkout/return?reference=${reference}&trxref=${reference}`, { waitUntil: "load", timeout: 60000 });
      await rp.waitForSelector("luran-checkout-return .lp-return-title");
      await rp.waitForTimeout(500);
      if (name === "pending") notes.push(`return headers: referrer-policy=${res?.headers()["referrer-policy"]}, cache-control=${res?.headers()["cache-control"]}`);
      await rp.screenshot({ path: path.join(OUT, `return-${name}-${w}.png`) });
      if (name === "paid") notes.push(`${w}px: cart after paid = ${await rp.evaluate(() => localStorage.getItem("luran-cart"))}`);
      await rp.close();
    }
    // ---- still pending after 2 minutes: the page's clock is moved, not the wall clock
    await mock("order", { reference, status: "pending" });
    const tp = await ctx.newPage();
    await tp.clock.install();
    await tp.goto(`${SITE}/_luran/checkout/return?reference=${reference}`, { waitUntil: "load" });
    await tp.waitForSelector("luran-checkout-return .lp-return-title");
    for (let i = 0; i < 90; i++) {
      if ((await tp.locator("luran-checkout-return .lp-return-title").textContent()) === "Still waiting for confirmation") break;
      await tp.clock.runFor(3000);
      await tp.waitForTimeout(40);
    }
    await tp.waitForTimeout(300);
    await tp.screenshot({ path: path.join(OUT, `return-timeout-${w}.png`) });
    await tp.close();
    const mp = await ctx.newPage();
    await mp.goto(`${SITE}/_luran/checkout/return?reference=lo-00000000000000000000000000000000`, { waitUntil: "load" });
    await mp.waitForSelector("luran-checkout-return .lp-return-title");
    await mp.screenshot({ path: path.join(OUT, `return-missing-${w}.png`) });
    notes.push(`${w}px: requests outside the site: ${outside.join(", ") || "none"}`);
    await ctx.close();
  }
  await browser.close();
  writeFileSync(path.join(OUT, "run-notes.txt"), notes.join("\n") + `\nproblems: ${problems}\n`);
  console.log(notes.join("\n"));
  if (problems) process.exit(1);
}
void main();
