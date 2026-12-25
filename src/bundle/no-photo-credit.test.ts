// Run: npx tsx --test src/bundle/no-photo-credit.test.ts      (needs a Chromium; skipped where none is installed)
// A site that has Unsplash and Pixabay `photoCredits` (an old bundle, or an API that still sends them) shows visitors NO photo credit:
// no footer line, no label on the picture, nothing on hover. Real Chromium, the real CSP, the page exactly as the renderer serves it.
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
const CREDITS = [
  { provider: "unsplash", photographer: "Ada Lens", photographerUrl: "https://unsplash.com/@ada?utm_source=luran&utm_medium=referral", pageUrl: "https://unsplash.com/photos/u1?utm_source=luran&utm_medium=referral", slots: ["hero-image"] },
  { provider: "pixabay", photographer: "Pix Er", photographerUrl: "https://pixabay.com/users/Pix%20Er-99/", pageUrl: "https://pixabay.com/photos/desk-7/", slots: ["story-image"] },
];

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

test("a site with photo credits shows visitors none: not in the footer, not on the picture, not on hover", CHROME, async () => {
  const [withCredits, without] = [await serve(CREDITS), await serve([])];
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const violations: string[] = [];
  page.on("console", (m) => /Content Security Policy/i.test(m.text()) && violations.push(m.text()));
  try {
    await page.route("https://images.unsplash.com/**", (route) => route.fulfill({ status: 200, contentType: "image/svg+xml", body: SVG }));
    const raw = await (await page.request.get(withCredits + "/")).text();
    const plain = await (await page.request.get(without + "/")).text();
    assert.equal(raw, plain, "the served page is identical with and without credits");
    await page.goto(withCredits + "/", { waitUntil: "load" });
    const img = page.locator('img[data-slot="hero-image"]');
    assert.equal(await img.count(), 1, "the picture is on the page");
    await img.evaluate((e) => e.scrollIntoView({ block: "end" }));
    const b = (await img.boundingBox())!;
    await img.hover({ position: { x: b.width / 2, y: b.height - 120 } });
    await page.waitForTimeout(300);
    const text = await page.evaluate(() => document.body.innerText);
    assert.ok(!/photos?\s*(by|:)|unsplash|pixabay|ada lens|pix er/i.test(text), `no credit text anywhere: ${text.slice(-200)}`);
    assert.equal(await page.locator("a[href*='unsplash.com'], a[href*='pixabay.com'], [data-luran-credit], [data-luran-photo-credits]").count(), 0);
    assert.deepEqual(violations, []);
  } finally {
    await page.close();
  }
});
