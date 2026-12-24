// Run: npx tsx --test src/qa/bundle-qa.test.ts      (the browser tests need a Chromium; they are skipped where none is installed)
// The QA worker on BUNDLE sites (docs/sop/bundle-qa.md): the four corpus sites, three seeded defects, a draft. Sites are served by
// src/qa/seed/bundle-site.ts with the renderer's own Response builders, so the markup, hashes and the real CSP are what a visitor gets.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { cspFindings, cspFromConsole, imageFindings, isCspConsoleText, isPlaceholderSrc, mergeCsp, overlapFindings, runtimeFindings } from "./analyze";
import { findChromium, launchBrowser } from "./browser";
import { CODES } from "./codes";
import { PreviewError } from "./preview-session";
import { mergeFindings } from "./report";
import { runQa, type QaOptions } from "./runner";
import { bindSlots, loadBundleFixture, mockExternalHosts, serveBundleSite } from "./seed/bundle-site";
import type { Finding, QaReport, RawImage, RawPage, RawText } from "./types";

const CHROME = { skip: findChromium() ? false : "no Chromium available" };
const CORPUS = ["store-fashion", "portfolio-developer", "law-firm", "restaurant"] as const;
// slots whose asset has source.kind "none" in the shipped corpus (fixtures/bundles/valid): the renderer shows its neutral placeholder there
const SHIPPED_UNFILLED: Record<(typeof CORPUS)[number], string[]> = {
  "store-fashion": ["hero-image", "story-image"],
  "portfolio-developer": ["work-four", "work-one", "work-three", "work-two"],
  "law-firm": [],
  restaurant: ["hero-plate"],
};

let browser: Browser | undefined;
before(async () => {
  if (!CHROME.skip) browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
});

// ---------------------------------------------------------------- pure checks (no browser)
const ctx = { viewportWidth: 360, page: "" };
const img = (over: Partial<RawImage>): RawImage => ({ selector: "img", src: "", alt: "x", role: null, naturalW: 0, naturalH: 0, renderedW: 0, renderedH: 0, complete: true, visible: true, ...over });
const PLACEHOLDER = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http";
const rawPage = (images: RawImage[]): RawPage => ({ url: "http://x/", pageSlug: "", viewport: { width: 360, height: 740 }, docScrollWidth: 360, docScrollHeight: 800, overflowX: [], texts: [], taps: [], images, links: [], clips: [], nodeCount: 10 });

test("new codes exist with the agreed severities", () => {
  assert.equal(CODES.QA_UNFILLED_IMAGE_SLOT.severity, "warning");
  assert.equal(CODES.QA_CSP_VIOLATION.severity, "error");
  assert.equal(CODES.QA_OVERFLOW_X.severity, "error", "sideways overflow is an ERROR, at every width it is measured");
});

test("an <img data-slot> with no bound image is QA_UNFILLED_IMAGE_SLOT (warning); a bound one, and a plain placeholder image, are not", () => {
  assert.ok(isPlaceholderSrc(PLACEHOLDER) && isPlaceholderSrc("") && isPlaceholderSrc(null) && !isPlaceholderSrc("https://res.cloudinary.com/x/y.png"));
  const f = imageFindings(
    rawPage([
      img({ slot: "hero", srcAttr: PLACEHOLDER, src: PLACEHOLDER, selector: "section#hero > img" }),
      img({ slot: "gallery", srcAttr: null, src: "", selector: "section#gallery > img" }),
      img({ slot: "bound", srcAttr: "https://res.cloudinary.com/x/y.png", src: "https://res.cloudinary.com/x/y.png", naturalW: 10, renderedW: 10 }),
      img({ slot: null, srcAttr: PLACEHOLDER, src: PLACEHOLDER, alt: "A logo, inline svg", naturalW: 10, renderedW: 10 }), // not a slot: the renderer did not put it there
    ]),
    [],
    ctx,
  );
  const slots = f.filter((x) => x.code === "QA_UNFILLED_IMAGE_SLOT");
  assert.deepEqual(slots.map((x) => x.detail?.slot).sort(), ["gallery", "hero"]);
  assert.ok(slots.every((x) => x.severity === "warning" && x.selector));
  assert.equal(f.filter((x) => x.code !== "QA_UNFILLED_IMAGE_SLOT").length, 0, "nothing else is said about the placeholder, the bound slot or the non-slot image");
});

test("CSP: events and console lines become one QA_CSP_VIOLATION error per blocked target, and the console error is not ALSO reported", () => {
  const consoleLines = [
    `Loading the image 'https://evil.test/pixel.png' violates the following Content Security Policy directive: "img-src 'self' data:". The action has been blocked.`,
    `Connecting to 'https://evil.test/beacon?x=1' violates the following Content Security Policy directive: "connect-src 'self'". The action has been blocked.`,
    `Fetch API cannot load https://evil.test/beacon?x=1. Refused to connect because it violates the document's Content Security Policy.`,
    `Refused to apply inline style because it violates the following Content Security Policy directive: "style-src 'self'". Either the 'unsafe-inline' keyword...`,
  ];
  assert.ok(consoleLines.every(isCspConsoleText));
  assert.equal(cspFromConsole(consoleLines[2])?.blocked, "https://evil.test/beacon?x=1", "a fetch error names its URL, trailing full stop removed");
  assert.equal(cspFromConsole(consoleLines[3])?.blocked, "inline", "quotes after 'violates' belong to the directive, not the target");
  const merged = mergeCsp([{ directive: "img-src", blocked: "https://evil.test/pixel.png", source: "event" }], consoleLines);
  const f = cspFindings(merged, ctx);
  assert.deepEqual(f.map((x) => x.detail?.blocked).sort(), ["https://evil.test/beacon?x=1", "https://evil.test/pixel.png", "inline"]);
  assert.ok(f.every((x) => x.code === "QA_CSP_VIOLATION" && x.severity === "error"));
  assert.equal(runtimeFindings(consoleLines.map((text) => ({ kind: "console" as const, text })), [], ctx).length, 0, "the same lines are not a second, vaguer QA_CONSOLE_ERROR");
  assert.equal(runtimeFindings([{ kind: "console", text: "TypeError: x is not a function" }], [], ctx).length, 1, "other console errors still are");
  // two different violations on one page stay two findings through the viewport merge
  assert.equal(mergeFindings([...f, ...f.map((x) => ({ ...x, viewports: [768] }))]).length, 3);
});

test("a parent's text box is not an overlap with its own inline child (<h1>I build <span>fast</span> software</h1>)", () => {
  const t = (over: Partial<RawText>): RawText => ({ selector: "p", text: "t", rect: { x: 0, y: 0, w: 300, h: 40 }, color: "rgb(0,0,0)", fontSizePx: 16, fontWeight: 400, opacity: 1, bg: null, complex: false, ...over });
  const page = (texts: RawText[]) => ({ ...rawPage([]), texts });
  const parentChild = [t({ selector: "h1", eid: 1, anc: [9], text: "I build software" }), t({ selector: "h1 > span", eid: 2, anc: [1, 9], text: "fast, careful", rect: { x: 60, y: 0, w: 120, h: 40 } })];
  assert.equal(overlapFindings(page(parentChild), ctx).length, 0);
  const siblings = [t({ selector: "p:nth-of-type(1)", eid: 3, anc: [9], text: "one" }), t({ selector: "p:nth-of-type(2)", eid: 4, anc: [9], text: "two" })];
  assert.equal(overlapFindings(page(siblings), ctx).length, 1, "two unrelated texts on top of each other still are");
});

// ---------------------------------------------------------------- real browser, real renderer responses
const FAST: Partial<QaOptions> = { skipAxe: true, skipPixelContrast: true, maxPages: 4 };
const codes = (r: QaReport, severity?: Finding["severity"]) => [...new Set(r.findings.filter((f) => !severity || f.severity === severity).map((f) => f.code))].sort();

async function qa(file: string, extra: { bind?: boolean; bound?: string; opts?: Partial<QaOptions> } = {}) {
  const bundle = loadBundleFixture(file).bundle;
  const site = await serveBundleSite({ published: extra.bind ? bindSlots(bundle) : bundle, bound: extra.bound });
  try {
    const watched: { url: string; outcome: string }[] = [];
    const report = await runQa({
      ...FAST,
      baseUrl: site.origin,
      browser,
      prepare: async (page) => {
        await mockExternalHosts(page);
        page.on("requestfailed", (r) => /evil\.test/.test(r.url()) && watched.push({ url: r.url(), outcome: r.failure()?.errorText ?? "failed" }));
        page.on("response", (r) => /evil\.test/.test(r.url()) && watched.push({ url: r.url(), outcome: `answered ${r.status()}` }));
      },
      ...extra.opts,
    });
    return { report, hits: site.hits, watched };
  } finally {
    await site.close();
  }
}

/** Findings that mean a bundle is broken for a visitor, whatever its design: none of these may appear on a good site. */
const BROKEN = ["QA_OVERFLOW_X", "QA_TEXT_OFFSCREEN", "QA_CSP_VIOLATION", "QA_PAGE_LOAD_FAILED", "QA_PAGE_ERROR", "QA_CONSOLE_ERROR", "QA_LINK_BROKEN", "QA_LINK_ANCHOR_MISSING", "QA_IMG_BROKEN", "QA_REQUEST_FAILED"];

for (const name of CORPUS) {
  test(`corpus ${name}: no overflow at 360 or 390, no CSP violation (parts runtime and site js included), no broken page; unfilled slots are exactly its source-none slots`, CHROME, async () => {
    const { report, hits } = await qa(`fixtures/bundles/valid/${name}.json`, { bound: name });
    assert.deepEqual(codes(report).filter((c) => BROKEN.includes(c)), [], JSON.stringify(report.findings.filter((f) => BROKEN.includes(f.code)).map((f) => [f.code, f.page, f.message])));
    assert.ok(report.viewports.length === 3 && report.viewports.every((v) => v.pages.length >= 2), "three viewports, several pages each (published bundle pages were crawled)");
    assert.ok(hits.some((h) => /\/_luran\/parts\.[0-9a-f]{12}\.js$/.test(h.path)), "the parts runtime really ran");
    assert.deepEqual(
      report.findings.filter((f) => f.code === "QA_UNFILLED_IMAGE_SLOT").map((f) => f.detail?.slot as string).sort().filter((s, i, a) => a.indexOf(s) === i),
      SHIPPED_UNFILLED[name],
    );
    // CLEAN bar for the corpus (docs/sop/bundle-corpus-fixes.md): no error, and no warning other than an unfilled image slot. The corpus is the example a
    // model copies, so contrast, tap targets and layout shift are held to the same bar as a broken page. Fix the corpus, never loosen a check.
    assert.equal(report.blocked, false);
    assert.deepEqual(report.findings.filter((f) => f.severity !== "info" && f.code !== "QA_UNFILLED_IMAGE_SLOT").map((f) => [f.severity, f.code, f.page, f.message]), []);
  });
}

test("corpus with every slot bound: no QA_UNFILLED_IMAGE_SLOT at all", CHROME, async () => {
  const { report } = await qa("fixtures/bundles/valid/portfolio-developer.json", { bind: true, bound: "portfolio-developer" });
  assert.equal(report.findings.filter((f) => f.code === "QA_UNFILLED_IMAGE_SLOT").length, 0);
  assert.deepEqual(report.findings.filter((f) => f.severity !== "info"), [], "portfolio-developer is fully clean (no error, no warning) once its slots are bound");
});

test("seeded overflow: an ERROR with the offending element, at 360 AND 390; the 390 pass runs even when 360 is not a requested viewport", CHROME, async () => {
  const both = await qa("fixtures/qa/bundles/seeded-overflow.json");
  const f = both.report.findings.find((x) => x.code === "QA_OVERFLOW_X");
  assert.ok(f, "found");
  assert.equal(f.severity, "error");
  assert.deepEqual(f.viewports, [360, 390]);
  assert.match(f.selector ?? "", /promo-banner/, "names the element that is too wide");
  assert.equal(f.sectionId, "promo");
  assert.match(f.message, /promo-banner/);
  assert.ok(both.report.blocked);
  assert.equal(both.report.viewports.length, 3, "the 390 probe is not a reported viewport: the response lists the three that were fully measured");

  const phoneOnly390 = await qa("fixtures/qa/bundles/seeded-overflow.json", { opts: { viewports: [{ width: 768, height: 1024, name: "tablet" }, { width: 1280, height: 800, name: "desktop" }] } });
  const g = phoneOnly390.report.findings.find((x) => x.code === "QA_OVERFLOW_X");
  assert.ok(g, "still found with no phone viewport requested");
  assert.deepEqual(g.viewports, [390]);
  assert.equal(g.detail?.overshootPx, 24, "a 390px banner after a 24px gutter, on a 390px phone");
});

test("a spec-style page that is NOT a bundle gets no extra 390 pass", CHROME, async () => {
  // detection is by the bundle's section marker; nothing else is probed unless asked for
  const { report } = await qa("fixtures/bundles/valid/law-firm.json", { opts: { overflowWidths: [] } });
  assert.ok(report.findings.every((f) => !f.viewports.includes(390)));
});

test("seeded motion defects: content stuck at opacity 0 is an ERROR with the element, an animation that ignores reduced motion is a WARNING", CHROME, async () => {
  const { report } = await qa("fixtures/qa/bundles/seeded-motion.json");
  const hidden = report.findings.find((x) => x.code === "QA_MOTION_HIDES_CONTENT");
  assert.ok(hidden, "found");
  assert.equal(hidden.severity, "error", "three blocks of text that never appear");
  assert.equal(hidden.sectionId, "motion");
  assert.match(hidden.selector ?? "", /p\.rv|\.rv/);
  assert.equal(hidden.detail?.count, 3);
  const still = report.findings.find((x) => x.code === "QA_MOTION_IGNORES_REDUCED");
  assert.ok(still, "found");
  assert.equal(still.severity, "warning");
  assert.deepEqual(still.detail?.names, ["spin"]);
  assert.ok(report.blocked);
});

test("seeded unfilled slot: one WARNING naming the slot and the element; it does not block", CHROME, async () => {
  const { report } = await qa("fixtures/qa/bundles/seeded-unfilled-slot.json");
  const f = report.findings.filter((x) => x.code === "QA_UNFILLED_IMAGE_SLOT");
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "warning");
  assert.equal(f[0].detail?.slot, "chef-portrait");
  assert.equal(f[0].sectionId, "chef");
  assert.match(f[0].selector ?? "", /img/);
  assert.ok(!report.findings.some((x) => ["QA_OVERFLOW_X", "QA_CSP_VIOLATION"].includes(x.code)));
});

test("seeded CSP violation: css and js that reach for https://evil.test are blocked by the CSP and reported as QA_CSP_VIOLATION errors; evil.test is never reached", CHROME, async () => {
  const { report, watched } = await qa("fixtures/qa/bundles/seeded-csp.json");
  const f = report.findings.filter((x) => x.code === "QA_CSP_VIOLATION");
  assert.ok(f.every((x) => x.severity === "error"));
  assert.ok(f.some((x) => x.detail?.directive === "img-src" && String(x.detail?.blocked).startsWith("https://evil.test/pixel.png")), JSON.stringify(f.map((x) => x.detail)));
  assert.ok(f.some((x) => x.detail?.directive === "connect-src" && String(x.detail?.blocked).startsWith("https://evil.test/beacon")), "the js fetch");
  assert.ok(f.some((x) => String(x.detail?.file ?? "").includes("/_luran/site.")), "the finding names the site file the violation came from");
  assert.ok(watched.length >= 1, "the page did try to reach evil.test");
  assert.ok(watched.every((w) => /csp/i.test(w.outcome)), `every attempt died on the CSP (not on the worker's egress rules, not answered): ${JSON.stringify(watched)}`);
  assert.ok(report.blocked);
  assert.ok(!report.findings.some((x) => x.code === "QA_CONSOLE_ERROR" && /evil\.test/.test(x.message)), "reported once, as a CSP violation");
});

test("a DRAFT bundle is checked through the cookie-gated preview route; the published version is not what is judged", CHROME, async () => {
  const TOKEN = "qa-test-token-not-a-secret";
  const published = loadBundleFixture("fixtures/bundles/valid/restaurant.json").bundle;
  const draft = loadBundleFixture("fixtures/qa/bundles/seeded-overflow.json").bundle;
  const site = await serveBundleSite({ published, draft, draftToken: TOKEN, bound: "restaurant" });
  try {
    const opts = { ...FAST, baseUrl: site.origin, browser, prepare: mockExternalHosts };
    const asDraft = await runQa({ ...opts, preview: { token: TOKEN } });
    const o = asDraft.findings.find((x) => x.code === "QA_OVERFLOW_X");
    assert.ok(o && o.severity === "error" && /promo-banner/.test(o.selector ?? ""), "the defect that exists only in the draft is found");
    const page = site.hits.filter((h) => h.cookie && /preview=1/.test(h.path) && !h.path.startsWith("/_luran/"));
    assert.ok(page.length >= 3, "page loads carried the preview cookie and flag");
    assert.equal(site.hits.filter((h) => h.path.includes("pt=")).length, 1, "the token is on exactly one request");
    assert.ok(site.hits.some((h) => h.path === "/_luran/preview-bridge.js" && h.cookie && h.status === 200), "the draft's preview bridge loaded: that is how the worker knows it is looking at the draft");
    assert.ok(!JSON.stringify(asDraft).includes(TOKEN), "no token in the report");
    const asPublished = await runQa({ ...opts });
    assert.ok(!asPublished.findings.some((x) => x.code === "QA_OVERFLOW_X"), "without the token the same URL is the published, clean site");
    await assert.rejects(runQa({ ...opts, preview: { token: "wrong-token" } }), PreviewError, "a token the renderer does not accept is 'QA unavailable', never a pass");
  } finally {
    await site.close();
  }
});

test("the report shape is unchanged: same top-level keys, same finding fields (new codes only)", CHROME, async () => {
  const { report } = await qa("fixtures/qa/bundles/seeded-overflow.json");
  assert.deepEqual(Object.keys(report).sort(), ["blocked", "durationMs", "findings", "id", "notVerified", "startedAt", "summary", "target", "tools", "viewports"]);
  const allowed = new Set(["code", "severity", "message", "viewports", "page", "sectionId", "selector", "detail"]);
  for (const f of report.findings) assert.ok(Object.keys(f).every((k) => allowed.has(k)), `${f.code} has only known fields`);
  assert.deepEqual(Object.keys(report.viewports[0]).sort(), ["pages", "viewport"]);
  assert.deepEqual(Object.keys(report.summary).sort(), ["errors", "info", "warnings"]);
});
