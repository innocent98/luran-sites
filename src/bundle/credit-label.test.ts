// Run: npx tsx --test src/bundle/credit-label.test.ts      (needs a Chromium; skipped where none is installed)
// The Unsplash credit on the picture, in a real browser under the real CSP: invisible until hover or keyboard focus, then
// inside the picture's own box, links with the utm parameters, no layout change, no CSP violation.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Browser } from "playwright-core";
import { findChromium, launchBrowser } from "../qa/browser";
import { assetResponse, documentResponse, type PublishedBundle } from "./serve";
import { validateBundle } from "./schema";

const CHROME = { skip: findChromium() ? false : "no Chromium available" };
const PHOTO = "https://images.unsplash.com/photo-1506905925346?ixid=M3w3OTA0NjF8MHwxfHNlYXJjaHwx&w=1600&q=80";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#456"/></svg>';
const CREDIT = { provider: "unsplash", photographer: "Ada Lens", photographerUrl: "https://unsplash.com/@ada?utm_source=luran&utm_medium=referral", pageUrl: "https://unsplash.com/photos/u1?utm_source=luran&utm_medium=referral", slots: ["hero-image"] };

let browser: Browser;
const servers: Server[] = [];
before(async () => {
  if (!CHROME.skip) browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  for (const s of servers) s.close();
});

async function serve(photoCredits: unknown[]): Promise<string> {
  const r = validateBundle(JSON.parse(readFileSync("fixtures/bundles/valid/store-fashion.json", "utf8")).bundle);
  if (!r.ok) throw new Error("corpus");
  r.bundle.assets[0].source = { kind: "upload", ref: PHOTO };
  const host = "credit.sites.test";
  const site: PublishedBundle = { kind: "published_bundle", siteId: "s", versionId: "v", etag: "e", host, primaryHost: host, publishedAt: null, bundle: r.bundle, partsHash: null, photoCredits, bound: JSON.parse(readFileSync("fixtures/bound/store-fashion.json", "utf8")), plan: { poweredByRequired: false } };
  const s = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const out = url.pathname.startsWith("/_luran/") ? assetResponse(site, url.pathname.slice("/_luran/".length), host) : documentResponse(site, url.pathname.split("/").filter(Boolean), { preview: false, parts: { current: null }, host });
    res.writeHead(out.status, Object.fromEntries(out.headers.entries()));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  servers.push(s);
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

/** Position and size of every element of the page except the credit labels (they are out of flow; everything else must not move). */
const LAYOUT = () =>
  [...document.querySelectorAll("body *")]
    .filter((e) => !e.closest("[data-luran-credit]"))
    .map((e) => {
      const r = e.getBoundingClientRect();
      return `${e.tagName}${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`;
    })
    .join("|");

test("the credit is on the image: hidden until hover or focus, inside the picture, no layout change, no CSP violation", CHROME, async () => {
  const [withCredit, without] = [await serve([CREDIT]), await serve([])];
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const violations: string[] = [];
  page.on("console", (m) => /Content Security Policy/i.test(m.text()) && violations.push(m.text()));
  try {
    await page.emulateMedia({ reducedMotion: "reduce" }); // the site's own entrance animations would make two loads differ by a few pixels
    await page.route("https://images.unsplash.com/**", (route) => route.fulfill({ status: 200, contentType: "image/svg+xml", body: SVG }));
    await page.goto(without + "/", { waitUntil: "load" });
    await page.waitForTimeout(800);
    const baseline = await page.evaluate(LAYOUT);
    await page.goto(withCredit + "/", { waitUntil: "load" });
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(LAYOUT), baseline, "adding the credit label moves nothing");
    assert.equal(await page.locator("[data-luran-photo-credits]").count(), 0, "no footer credit line");
    assert.equal(await page.locator("footer").getByText("Photo", { exact: false }).count(), 0);
    const label = page.locator("[data-luran-credit]");
    assert.equal(await label.count(), 1);
    assert.equal(await label.evaluate((e) => getComputedStyle(e).opacity), "0", "hidden at rest");
    // hover the picture's container: the label shows, inside the picture's own box
    const img = page.locator('img[data-slot="hero-image"]');
    await img.evaluate((e) => e.scrollIntoView({ block: "end" })); // the picture is taller than the screen: bring its bottom corner into view
    const size = (await img.boundingBox())!;
    await img.hover({ position: { x: size.width / 2, y: size.height - 120 } });
    await page.waitForTimeout(300);
    assert.equal(await label.evaluate((e) => getComputedStyle(e).opacity), "1", "shown on hover");
    const [ib, lb] = await Promise.all([img.boundingBox(), label.boundingBox()]);
    const slack = 1;
    assert.ok(ib && lb && lb.x >= ib.x - slack && lb.y >= ib.y - slack && lb.x + lb.width <= ib.x + ib.width + slack && lb.y + lb.height <= ib.y + ib.height + slack, `label ${JSON.stringify(lb)} inside image ${JSON.stringify(ib)}`);
    assert.ok(lb.x + lb.width > ib.x + ib.width - 16 && lb.y + lb.height > ib.y + ib.height - 16, "bottom-right corner");
    assert.equal((await label.textContent())?.replace(/\s+/g, " ").trim(), "Photo by Ada Lens on Unsplash");
    const hrefs = await label.locator("a").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
    assert.deepEqual(hrefs, ["https://unsplash.com/@ada?utm_source=luran&utm_medium=referral", "https://unsplash.com/?utm_source=luran&utm_medium=referral"]);
    // moving away hides it again
    await page.mouse.move(2, 2);
    await page.waitForTimeout(300);
    assert.equal(await label.evaluate((e) => getComputedStyle(e).opacity), "0");
    // keyboard: tabbing onto the (invisible) link reveals it
    await page.locator("[data-luran-credit] a").first().focus();
    await page.waitForTimeout(300);
    assert.equal(await label.evaluate((e) => getComputedStyle(e).opacity), "1", "shown on keyboard focus");
    assert.deepEqual(violations, []);
  } finally {
    await page.close();
  }
});
