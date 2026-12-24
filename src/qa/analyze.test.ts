import assert from "node:assert/strict";
import { test } from "node:test";
import { axeFindings, clipFindings, contrastFindings, hasSpacing, imageFindings, isWeakAlt, linkFindings, metricFindings, motionFindings, navFindings, overflowFindings, overlapFindings, runtimeFindings, sectionCountFindings, tapFindings, worstContrast } from "./analyze";
import type { Rgba } from "./color";
import type { RawBox, RawPage, RawText } from "./types";

const ctx = { viewportWidth: 360, page: "" };
const page = (over: Partial<RawPage> = {}): RawPage => ({
  url: "http://x.localhost/", pageSlug: "", viewport: { width: 360, height: 740 }, docScrollWidth: 360, docScrollHeight: 3000,
  overflowX: [], texts: [], taps: [], images: [], links: [], clips: [], nodeCount: 100, ...over,
});
const text = (over: Partial<RawText> = {}): RawText => ({
  selector: "p", sectionId: "hero", text: "Hello", rect: { x: 10, y: 10, w: 100, h: 20 }, color: "rgb(0, 0, 0)", fontSizePx: 16, fontWeight: 400, opacity: 1, bg: "rgb(255, 255, 255)", complex: false, ...over,
});
const box = (x: number, y: number, w: number, h: number, over: Partial<RawBox> = {}): RawBox => ({ selector: "a", sectionId: "hero", tag: "a", text: "Go", rect: { x, y, w, h }, ...over });
const white = (n = 5): Rgba[] => Array.from({ length: n }, () => ({ r: 255, g: 255, b: 255, a: 1 }));

test("overflow: page wider than viewport is an error naming the culprit; fits are clean", () => {
  assert.deepEqual(overflowFindings(page(), ctx), []);
  const f = overflowFindings(page({ docScrollWidth: 520, overflowX: [{ ...box(0, 0, 520, 40), overshoot: 160 }] }), ctx);
  assert.equal(f.length, 1);
  assert.equal(f[0].code, "QA_OVERFLOW_X");
  assert.equal(f[0].severity, "error");
  assert.equal((f[0].detail as { overshootPx: number }).overshootPx, 160);
});

test("edge gutter: a body narrower than the viewport is flagged, a full-width body is not", () => {
  assert.equal(overflowFindings(page({ body: { left: 0, right: 360 } }), ctx).length, 0);
  const f = overflowFindings(page({ body: { left: 8, right: 352 } }), ctx);
  assert.equal(f.length, 1);
  assert.equal(f[0].code, "QA_EDGE_GUTTER");
});

test("offscreen text is an error, but not inside an intended horizontal scroller", () => {
  const long = text({ text: "Supercalifragilistic", rect: { x: 20, y: 5, w: 500, h: 20 } });
  assert.equal(overflowFindings(page({ texts: [long] }), ctx).some((f) => f.code === "QA_TEXT_OFFSCREEN"), true);
  assert.equal(overflowFindings(page({ texts: [{ ...long, scroller: true }] }), ctx).length, 0);
});

test("clipped text is reported once per section and skips what is already off-screen", () => {
  const clip = { selector: "h1", sectionId: "hero", text: "Big", overX: 0, overY: 30, width: 100, height: 40, by: "div" };
  assert.equal(clipFindings(page({ clips: [clip, { ...clip, selector: "h2" }] }), ctx).length, 1);
  assert.equal(clipFindings(page({ clips: [{ ...clip, overY: 1 }] }), ctx).length, 0);
});

test("overlap: heavy overlap is an error, light is ignored, disjoint is clean", () => {
  const a = text({ selector: "a", rect: { x: 0, y: 0, w: 100, h: 20 } });
  const same = text({ selector: "b", rect: { x: 0, y: 2, w: 100, h: 20 } });
  const apart = text({ selector: "c", rect: { x: 0, y: 40, w: 100, h: 20 } });
  assert.equal(overlapFindings(page({ texts: [a, apart] }), ctx).length, 0);
  const f = overlapFindings(page({ texts: [a, same] }), ctx);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, "error");
});

test("contrast: black on white passes; grey fails AA as a warning; very low is an error; pixels beat the DOM colour", () => {
  assert.equal(contrastFindings(page({ texts: [text()] }), ctx).length, 0);
  const grey = text({ color: "rgb(150, 150, 150)" }); // ~2.9 on white
  const mid = text({ color: "rgb(130, 130, 130)" }); // ~3.5 on white
  assert.equal(contrastFindings(page({ texts: [grey] }), ctx)[0].code, "QA_CONTRAST_LOW");
  const aa = contrastFindings(page({ texts: [mid] }), ctx)[0];
  assert.equal(aa.code, "QA_CONTRAST_AA");
  assert.equal(aa.severity, "warning");
  // DOM says white but the sampled pixels are dark: white text over a dark photo is fine, black text is not
  const darkPx: Rgba[] = Array.from({ length: 10 }, () => ({ r: 10, g: 10, b: 10, a: 1 }));
  const onPhoto = text({ color: "rgb(0, 0, 0)", complex: true, bg: null });
  const f = contrastFindings(page({ texts: [onPhoto] }), ctx, new Map([[0, darkPx]]));
  assert.equal(f[0].code, "QA_CONTRAST_LOW");
});

test("contrast: large text needs only 3:1, transparent text is skipped, unresolvable backgrounds are 'unverifiable'", () => {
  const big = text({ color: "rgb(120, 120, 120)", fontSizePx: 32 }); // 4.0 on white: fails 4.5 but large text needs 3
  assert.equal(contrastFindings(page({ texts: [big] }), ctx).length, 0);
  assert.equal(contrastFindings(page({ texts: [text({ color: "rgba(0, 0, 0, 0)" })] }), ctx).length, 0);
  const photo = text({ complex: true, bg: null });
  assert.equal(contrastFindings(page({ texts: [photo] }), ctx)[0].code, "QA_CONTRAST_UNVERIFIABLE");
});

test("contrast: one bad palette is one finding per section with a count, not one per element", () => {
  const many = Array.from({ length: 30 }, (_, i) => text({ selector: `p${i}`, color: "rgb(170, 170, 170)" }));
  const f = contrastFindings(page({ texts: many }), ctx);
  assert.equal(f.length, 1);
  assert.equal((f[0].detail as { count: number }).count, 30);
});

test("worstContrast uses the 10th percentile so one noisy pixel cannot decide", () => {
  const px = [...white(19), { r: 0, g: 0, b: 0, a: 1 }]; // one black pixel in 20
  const r = worstContrast({ r: 0, g: 0, b: 0, a: 1 }, 1, px)!;
  assert.ok(r > 15, String(r));
  assert.equal(worstContrast({ r: 0, g: 0, b: 0, a: 1 }, 1, []), null);
});

test("tap targets: tiny with no spacing is an error, tiny with room passes, 24-43px is a mobile warning, inline links exempt", () => {
  const tiny = { ...box(0, 0, 20, 20), inlineInText: false };
  const crowded = { ...box(20, 0, 20, 20), inlineInText: false };
  assert.equal(tapFindings(page({ taps: [tiny, crowded] }), ctx).some((f) => f.code === "QA_TAP_TARGET_TINY"), true);
  assert.equal(tapFindings(page({ taps: [tiny] }), ctx).some((f) => f.code === "QA_TAP_TARGET_TINY"), false);
  const mid = { ...box(0, 0, 100, 35), inlineInText: false };
  assert.equal(tapFindings(page({ taps: [mid] }), ctx)[0].code, "QA_TAP_TARGET_SMALL");
  assert.equal(tapFindings(page({ taps: [mid], viewport: { width: 1280, height: 800 } }), { ...ctx, viewportWidth: 1280 }).length, 0);
  assert.equal(tapFindings(page({ taps: [{ ...tiny, inlineInText: true }, { ...crowded, inlineInText: true }] }), ctx).length, 0);
  assert.equal(hasSpacing(tiny, [tiny, crowded]), false);
});

test("alt text: missing is an error, weak is a warning, empty alt is allowed", () => {
  const img = (alt: string | null) => ({ selector: "img", sectionId: "hero", src: "/a.jpg", alt, role: null, naturalW: 400, naturalH: 300, renderedW: 400, renderedH: 300, complete: true, visible: true });
  const net = [{ url: "/a.jpg", status: 200, type: "image", bytes: 5000 }];
  assert.equal(imageFindings(page({ images: [img(null)] }), net, ctx)[0].code, "QA_IMG_ALT_MISSING");
  assert.equal(imageFindings(page({ images: [img("IMG_2043.jpg")] }), net, ctx)[0].code, "QA_IMG_ALT_WEAK");
  assert.equal(imageFindings(page({ images: [img("   ")] }), net, ctx)[0].code, "QA_IMG_ALT_WEAK");
  assert.equal(imageFindings(page({ images: [img("")] }), net, ctx).length, 0);
  assert.equal(imageFindings(page({ images: [img("Tailor measuring a client")] }), net, ctx).length, 0);
  assert.equal(isWeakAlt("image"), true);
  assert.equal(isWeakAlt("A red kaftan on a hanger"), false);
});

test("images: broken needs a failed request, heavy bytes escalate, huge dimensions are grouped", () => {
  const base = { selector: "img", sectionId: "hero", src: "/b.jpg", alt: "x y z", role: null, naturalW: 0, naturalH: 0, renderedW: 0, renderedH: 0, complete: true, visible: true };
  assert.equal(imageFindings(page({ images: [base] }), [{ url: "/b.jpg", status: 404, type: "image", bytes: 0 }], ctx)[0].code, "QA_IMG_BROKEN");
  // an SVG with no intrinsic size reports naturalW 0 but loaded fine: not broken
  assert.equal(imageFindings(page({ images: [base] }), [{ url: "/b.jpg", status: 200, type: "image", bytes: 800 }], ctx).length, 0);
  const big = { ...base, naturalW: 4000, naturalH: 4000, renderedW: 300, renderedH: 300 };
  assert.equal(imageFindings(page({ images: [big] }), [{ url: "/b.jpg", status: 200, type: "image", bytes: 2_000_000 }], ctx)[0].code, "QA_IMG_HUGE");
  assert.equal(imageFindings(page({ images: [big] }), [{ url: "/b.jpg", status: 200, type: "image", bytes: 600_000 }], ctx)[0].code, "QA_IMG_OVERSIZED");
  const thumbs = [1, 2, 3].map((i) => ({ ...big, selector: `i${i}`, src: `/t${i}.jpg` }));
  const grouped = imageFindings(page({ images: thumbs }), thumbs.map((t) => ({ url: t.src, status: 200, type: "image", bytes: 90_000 })), ctx);
  assert.equal(grouped.length, 1);
  assert.equal((grouped[0].detail as { count: number }).count, 3);
});

test("links: empty, missing anchor, malformed contact, broken internal, soft-blocked external", () => {
  const link = (over: object) => ({ selector: "a", sectionId: "hero", rawHref: "/x", href: "http://x.localhost/x", text: "t", internal: true, hash: null, hashTargetExists: null, ...over });
  const statuses = new Map([["http://x.localhost/x", 404], ["https://ext.example/", 403], ["https://gone.example/", 0]]);
  const codes = (links: object[]) => linkFindings(page({ links: links as never }), ctx, statuses).map((f) => f.code);
  assert.deepEqual(codes([link({ rawHref: "#", href: "http://x.localhost/#" })]), ["QA_LINK_EMPTY"]);
  assert.deepEqual(codes([link({ rawHref: "#menu", hash: "menu", hashTargetExists: false })]), ["QA_LINK_ANCHOR_MISSING"]);
  assert.deepEqual(codes([link({ rawHref: "tel:12ab", href: "tel:12ab" })]), ["QA_LINK_MALFORMED"]);
  assert.deepEqual(codes([link({ rawHref: "https://wa.me/+2348012345678", href: "https://wa.me/+2348012345678", internal: false })]), ["QA_LINK_MALFORMED"]);
  assert.deepEqual(codes([link({})]), ["QA_LINK_BROKEN"]);
  assert.deepEqual(codes([link({ rawHref: "https://ext.example/", href: "https://ext.example/", internal: false })]), []);
  assert.deepEqual(codes([link({ rawHref: "https://gone.example/", href: "https://gone.example/", internal: false })]), ["QA_LINK_EXTERNAL_UNREACHABLE"]);
  assert.deepEqual(codes([link({ rawHref: "https://wa.me/2348012345678", href: "https://wa.me/2348012345678", internal: false })]), []);
});

test("runtime: page errors are errors, console errors warn, resource-load noise is not double counted", () => {
  const f = runtimeFindings(
    [{ kind: "pageerror", text: "boom" }, { kind: "console", text: "bad thing" }, { kind: "console", text: "Failed to load resource: 404" }, { kind: "console", text: "bad thing" }],
    [{ url: "/app.js", status: 500, type: "script", bytes: 0 }, { url: "/favicon.ico", status: 404, type: "other", bytes: 0 }, { url: "/p.jpg", status: 404, type: "image", bytes: 0 }],
    ctx,
  );
  assert.deepEqual(f.map((x) => x.code).sort(), ["QA_CONSOLE_ERROR", "QA_PAGE_ERROR", "QA_REQUEST_FAILED"]);
});

test("metrics: CLS thresholds and budgets", () => {
  const m = { cls: 0.3, lcpMs: 5000, fcpMs: 100, requests: 90, transferBytes: 3_000_000, imageBytes: 0, jsBytes: 0, domNodes: 4000, loadMs: 100 };
  const f = metricFindings(m, ctx);
  assert.equal(f.find((x) => x.code === "QA_CLS_HIGH")!.severity, "error");
  assert.deepEqual(f.map((x) => x.code).sort(), ["QA_CLS_HIGH", "QA_PERF_DOM", "QA_PERF_LCP", "QA_PERF_REQUESTS", "QA_PERF_TRANSFER"]);
  assert.equal(metricFindings({ ...m, cls: 0.05, lcpMs: null, requests: 10, transferBytes: 1000, domNodes: 100 }, ctx).length, 0);
});

test("axe: critical blocks, serious warns, best-practice is info", () => {
  const v = (id: string, impact: string, tags: string[]) => ({ id, impact, help: "h", tags, nodes: [{ target: ["#a"] }] });
  const f = axeFindings([v("button-name", "critical", ["wcag2a"]), v("link-name", "serious", ["wcag2a"]), v("region", "moderate", ["best-practice"]), v("landmark-one-main", "serious", ["best-practice"])], ctx);
  assert.deepEqual(f.map((x) => [x.code, x.severity]), [["QA_A11Y_BUTTON_NAME", "error"], ["QA_A11Y_LINK_NAME", "warning"], ["QA_A11Y_REGION", "info"], ["QA_A11Y_LANDMARK_ONE_MAIN", "info"]]);
});

test("mobile nav: six or more visible header links with no menu toggle is an error on a phone; a toggle, fewer links or a wide screen is fine", () => {
  const many = page({ chrome: { headerLinksVisible: 7, hasToggle: false } });
  const f = navFindings(many, ctx);
  assert.equal(f.length, 1);
  assert.equal(f[0].code, "QA_MOBILE_NAV_MISSING");
  assert.equal(f[0].severity, "error");
  assert.deepEqual(navFindings(page({ chrome: { headerLinksVisible: 7, hasToggle: true } }), ctx), []);
  assert.deepEqual(navFindings(page({ chrome: { headerLinksVisible: 5, hasToggle: false } }), ctx), []);
  assert.deepEqual(navFindings(many, { viewportWidth: 1280, page: "" }), []);
  assert.deepEqual(navFindings(page(), ctx), [], "no chrome data (an old page shape) says nothing");
});

test("section count: a home page with fewer than five sections is a warning, judged once at laptop width; other pages are left alone", () => {
  const sections = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, type: "section", y: i * 600, h: 600 }));
  const wide = { viewportWidth: 1280, page: "" };
  const f = sectionCountFindings(page({ sections: sections(3) }), wide);
  assert.equal(f.length, 1);
  assert.equal(f[0].code, "QA_SECTIONS_FEW");
  assert.equal(f[0].severity, "warning");
  assert.deepEqual(sectionCountFindings(page({ sections: sections(5) }), wide), []);
  assert.deepEqual(sectionCountFindings(page({ sections: sections(3) }), { viewportWidth: 360, page: "" }), [], "once, not per viewport");
  assert.deepEqual(sectionCountFindings(page({ sections: sections(1) }), { viewportWidth: 1280, page: "contact" }), []);
  assert.deepEqual(sectionCountFindings(page(), wide), []);
});

test("motion: an animation still running with reduced motion on is a warning, once per page", () => {
  const running = [{ selector: "div.mesh", sectionId: "hero", name: "drift" }];
  const f = motionFindings(page({ motion: { running, runningCount: 3, hidden: [], hiddenCount: 0 } }), ctx);
  assert.equal(f.length, 1);
  assert.equal(f[0].code, "QA_MOTION_IGNORES_REDUCED");
  assert.equal(f[0].severity, "warning");
  assert.equal(f[0].sectionId, "hero");
  assert.match(f[0].message, /3 animations are still running/);
  assert.deepEqual(f[0].detail, { count: 3, names: ["drift"] });
});

test("motion: invisible content is a warning for one or two blocks and an error from three", () => {
  const hidden = [{ selector: "h2.rv", sectionId: "story", text: "Our story begins in 1998" }];
  const one = motionFindings(page({ motion: { running: [], runningCount: 0, hidden, hiddenCount: 1 } }), ctx);
  assert.equal(one[0].code, "QA_MOTION_HIDES_CONTENT");
  assert.equal(one[0].severity, "warning");
  assert.match(one[0].message, /1 block of content is invisible/);
  const many = motionFindings(page({ motion: { running: [], runningCount: 0, hidden, hiddenCount: 5 } }), ctx);
  assert.equal(many[0].severity, "error");
  assert.deepEqual(many[0].detail, { count: 5, samples: ["Our story begins in 1998"] });
});

test("motion: a still, fully visible page and a page with no motion data say nothing", () => {
  assert.deepEqual(motionFindings(page({ motion: { running: [], runningCount: 0, hidden: [], hiddenCount: 0 } }), ctx), []);
  assert.deepEqual(motionFindings(page(), ctx), []);
});
