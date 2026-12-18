/**
 * Gate G2 evidence runner. For each site, every page, at 375 / 768 / 1280 px:
 *   - full-page screenshot (JPEG)                       (--shots)
 *   - axe-core (WCAG 2.0/2.1/2.2 A+AA + best practice)  violations per page and width
 *   - horizontal overflow
 * Once per site at 1280: keyboard walk (every Tab stop must show a focus indicator, skip link first),
 * and prefers-reduced-motion (no running animation or long transition).
 *
 *   npx tsx scripts/g2-evidence.ts --port 3120 --sites danfo-strength,glow-salon --out docs/evidence/g2 [--shots]
 *
 * The renderer must already be running in disk mode (it serves sites/<slug>.json on <slug>.localhost).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Page } from "playwright-core";

const arg = (n: string, d?: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const PORT = arg("port", "3120")!;
const OUT = arg("out", "docs/evidence/g2")!;
const SITES = (arg("sites") ?? "").split(",").filter(Boolean);
const SHOTS = process.argv.includes("--shots");
const WIDTHS = [375, 768, 1280];
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AXE = readFileSync(path.resolve("node_modules/axe-core/axe.min.js"), "utf8");

type Viol = { id: string; impact: string | null; help: string; nodes: number; sample: string };
type PageResult = { site: string; page: string; width: number; axe: Viol[]; overflow: boolean; consoleErrors: string[]; shot?: string };

/** Lazy images only load near the viewport: walk the page so full-page screenshots and axe see them. */
async function loadLazy(page: Page) {
  await page.evaluate(async () => {
    const step = Math.max(300, window.innerHeight * 0.8);
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 90));
    }
    window.scrollTo(0, 0);
    await Promise.all(Array.from(document.images).map((i) => (i.complete ? undefined : new Promise((r) => { i.onload = i.onerror = () => r(undefined); setTimeout(r, 4000); }))));
  });
}

async function settle(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  // entrance animations change the effective colour mid-flight; measure the settled page
  await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))), new Promise((r) => setTimeout(r, 4000))]).then(() => undefined));
  await page.waitForTimeout(150);
}

async function axeRun(page: Page): Promise<Viol[]> {
  await page.evaluate(AXE);
  const r = await page.evaluate(async () => {
    // @ts-expect-error axe is injected
    const res = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return res.violations.map((v: { id: string; impact: string | null; help: string; nodes: { target: unknown[]; html: string; any: { data?: { fgColor?: string; bgColor?: string; contrastRatio?: number } }[] }[] }) => { const d = v.nodes[0]?.any?.[0]?.data; return { id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, sample: `${v.nodes[0]?.target?.join(" ")} :: ${v.nodes[0]?.html?.slice(0, 120)}${d?.fgColor ? ` :: fg ${d.fgColor} bg ${d.bgColor} ratio ${d.contrastRatio}` : ""}` }; });
  });
  return r as Viol[];
}

async function keyboardWalk(page: Page) {
  await page.goto(page.url(), { waitUntil: "domcontentloaded", timeout: 60000 });
  await settle(page);
  const stops: { tag: string; text: string; ring: boolean; inView: boolean }[] = [];
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    const s = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0 && cs.outlineColor !== "rgba(0, 0, 0, 0)";
      const shadow = cs.boxShadow !== "none";
      const r = el.getBoundingClientRect();
      return { tag: el.tagName.toLowerCase(), text: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40), ring: outline || shadow, inView: r.width > 0 && r.height > 0 };
    });
    if (!s) break;
    if (stops.length && stops[0].text === s.text && stops.length > 3 && s.tag === stops[0].tag) break; // wrapped around
    stops.push(s);
  }
  return { stops: stops.length, withoutFocusRing: stops.filter((s) => !s.ring).map((s) => `${s.tag}:${s.text}`), invisibleStops: stops.filter((s) => !s.inView).map((s) => `${s.tag}:${s.text}`), firstStop: stops[0]?.text ?? null };
}

async function reducedMotion(page: Page) {
  return page.evaluate(() => {
    const bad: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("*"))) {
      const cs = getComputedStyle(el);
      const dur = (v: string) => Math.max(0, ...v.split(",").map((x) => (x.trim().endsWith("ms") ? parseFloat(x) / 1000 : parseFloat(x) || 0)));
      if (cs.animationName !== "none" && dur(cs.animationDuration) > 0.05) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)} animation ${cs.animationName} ${cs.animationDuration}`);
      if (dur(cs.transitionDuration) > 0.05) bad.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)} transition ${cs.transitionDuration}`);
      if (cs.scrollBehavior === "smooth") bad.push(`${el.tagName.toLowerCase()} smooth scroll`);
    }
    return { offenders: bad.length, sample: bad.slice(0, 5) };
  });
}

// tsx/esbuild wraps named functions in __name(); the browser has no such helper.
const NAME_SHIM = "window.__name = (f) => f;";

async function main() {
  if (!SITES.length) throw new Error("--sites a,b,c");
  mkdirSync(path.join(OUT, "screens"), { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME, args: [`--host-resolver-rules=MAP *.localhost 127.0.0.1`] });
  const results: PageResult[] = [];
  const extra: Record<string, unknown> = {};
  for (const site of SITES) {
    const spec = JSON.parse(readFileSync(`sites/${site}.json`, "utf8"));
    const pages: string[] = spec.pages.map((p: { slug: string }) => p.slug);
    for (const w of WIDTHS) {
      const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, deviceScaleFactor: 1 });
      await ctx.addInitScript(NAME_SHIM);
      const page = await ctx.newPage();
      let consoleErrors: string[] = [];
      page.on("console", (m) => { if ((m.type() === "error" || m.type() === "warning") && !m.text().includes("net::ERR_")) consoleErrors.push(`${m.type()}: ${m.text().slice(0, 200)}`); });
      page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${String(e).slice(0, 200)}`));
      for (const slug of pages) {
        consoleErrors = [];
        const url = `http://${site}.localhost:${PORT}/${slug}`;
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await settle(page);
        await loadLazy(page);
        await page.waitForTimeout(600); // late image decodes shift layout; axe measures a settled page
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        const viol = await axeRun(page);
        let shot: string | undefined;
        if (SHOTS) {
          shot = `screens/${site}-${slug || "home"}-${w}.jpg`;
          await page.screenshot({ path: path.join(OUT, shot), fullPage: true, type: "jpeg", quality: 60 });
        }
        results.push({ site, page: `/${slug}`, width: w, axe: viol, overflow, consoleErrors: [...consoleErrors], shot });
        console.log(`${site} /${slug} @${w}: axe ${viol.length}${overflow ? " OVERFLOW" : ""}${consoleErrors.length ? ` console ${consoleErrors.length}: ${consoleErrors[0]}` : ""}`);
      }
      await ctx.close();
    }
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.addInitScript(NAME_SHIM);
      const page = await ctx.newPage();
      await page.goto(`http://${site}.localhost:${PORT}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await settle(page);
      const kb = await keyboardWalk(page);
      await ctx.close();
      const rctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
      await rctx.addInitScript(NAME_SHIM);
      const rpage = await rctx.newPage();
      await rpage.goto(`http://${site}.localhost:${PORT}/`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await settle(rpage);
      const rm = await reducedMotion(rpage);
      await rctx.close();
      extra[site] = { keyboard: kb, reducedMotion: rm };
      console.log(`${site} keyboard: ${kb.stops} stops, ${kb.withoutFocusRing.length} without ring, first="${kb.firstStop}"; reduced motion offenders: ${rm.offenders}`);
    }
  }
  await browser.close();
  const name = arg("name", "a11y");
  writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ at: new Date().toISOString(), results, extra }, null, 2));
  const total = results.reduce((a, r) => a + r.axe.length, 0);
  console.log(`\npages checked: ${results.length}, axe violations: ${total}, overflow pages: ${results.filter((r) => r.overflow).length}, pages with console errors/warnings: ${results.filter((r) => r.consoleErrors.length).length}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
