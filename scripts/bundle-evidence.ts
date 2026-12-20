/**
 * Screenshots of the four corpus bundle sites as the renderer serves them (docs/evidence/bundle-renderer/), plus a check that
 * no page logged a CSP violation. Needs the mock API on :4010 and `next dev -p 3100` against it (docs/sop/bundle-renderer.md).
 *   npx tsx scripts/bundle-evidence.ts
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { launchBrowser } from "../src/qa/browser";

const SLUGS = ["store-fashion", "portfolio-developer", "law-firm", "restaurant"];
const SIZES = [{ w: 360, h: 800 }, { w: 1280, h: 900 }];
const OUT = path.join(process.cwd(), "docs", "evidence", "bundle-renderer");

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await launchBrowser();
  let violations = 0;
  for (const slug of SLUGS) {
    for (const { w, h } of SIZES) {
      const page = await browser.newPage({ viewport: { width: w, height: h } });
      page.on("console", (m) => {
        if (/Content Security Policy|violates/i.test(m.text())) {
          violations++;
          console.error(`CSP: ${slug} ${w}: ${m.text()}`);
        }
      });
      const res = await page.goto(`http://${slug}.localhost:3100/`, { waitUntil: "networkidle", timeout: 60000 });
      await page.waitForTimeout(1000); // the parts fetch their data after load
      // Sections may reveal on scroll (tenant script): walk the page once so the full-page capture shows them.
      await page.evaluate(async () => {
        for (let y = 0; y < document.body.scrollHeight; y += 400) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 120));
        }
        window.scrollTo(0, 0);
      });
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(OUT, `${slug}-${w}.png`), fullPage: true });
      console.log(`${slug} ${w}px -> ${res?.status()} ${await page.title()}`);
      await page.close();
    }
  }
  await browser.close();
  if (violations) process.exit(1);
}
void main();
