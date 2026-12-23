/**
 * Drives Chromium over a rendered site and produces a QaReport. All judgement is in analyze.ts; this file only
 * gathers: load each page at each viewport, scroll it, measure it, screenshot it, run axe, probe links.
 */
import { createHash } from "node:crypto";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Browser, Page } from "playwright-core";
import { analyzePage, DEFAULT_BUDGET, mergeCsp, overflowFindings, type AxeViolation, type Budget, type ConsoleRecord } from "./analyze";
import { launchBrowser } from "./browser";
import { AXE_SKIP_RULES } from "./codes";
import { COLLECT_SCRIPT, HIDE_TEXT_CSS } from "./collect-script";
import { probeAll } from "./link-probe";
import { NetPolicy } from "./net-policy";
import { cookieForContext, exchangePreview, PreviewError, redactSecrets, renderFetchFollowing, withPreviewFlag, type PreviewAuth } from "./preview-session";
import { safeFetch, type SafeFetchOptions } from "./safe-fetch";
import { isBlocked, mergeFindings, summarize } from "./report";
import { decodePng, samplePixels } from "./sample";
import type { Rgba } from "./color";
import { DEFAULT_VIEWPORTS, type CspRecord, type Finding, type NetworkRecord, type PageMetrics, type QaReport, type RawPage, type Viewport, type ViewportReport } from "./types";

const require_ = createRequire(path.join(process.cwd(), "package.json"));

export type QaOptions = {
  /** Origin of the rendered site, e.g. `http://qa-abc.localhost:3110`. */
  baseUrl: string;
  id?: string;
  viewports?: Viewport[];
  /** Screenshots go here (`<viewport>-<page>.png`). Omit to skip saving. */
  outDir?: string;
  maxPages?: number;
  /** Probe external links too (publish check). Off for generate-time QA: it is slow and flaky offline. */
  checkExternalLinks?: boolean;
  budget?: Partial<Budget>;
  /** Reuse a browser (the server does, lazily: a draft that cannot be shown fails before Chromium is started); otherwise one is launched and closed. */
  browser?: Browser | (() => Promise<Browser>);
  /** Record/replay third-party images on disk so runs are deterministic and offline-safe. */
  imageCacheDir?: string;
  /** Runs on each new page before navigation (e.g. to mock a fixture host with page.route). Benchmark only. */
  prepare?: (page: Page) => Promise<void>;
  /** Seeded-defect hook: mutate the live DOM before measuring (benchmark only, never in production). */
  mutateDom?: (page: Page) => Promise<void>;
  /** Skip the pixel-sampling contrast pass (faster; DOM-only contrast). */
  skipPixelContrast?: boolean;
  skipAxe?: boolean;
  /** Only these page paths (default: discover from the home page). */
  pages?: string[];
  /**
   * Extra widths checked for sideways overflow ONLY (no screenshot, axe or link pass), after the main viewports. Default `[390]` for a
   * bundle site (a 390px phone is the width AI-written pages overflow at), nothing for a spec site. Findings use the same code,
   * `QA_OVERFLOW_X`, with the width in `viewports`.
   */
  overflowWidths?: number[];
  /**
   * Check the DRAFT the signed preview token points at, not the published site (see preview-session.ts). The token is
   * exchanged once in Node; every page is then loaded with `?preview=1` and must prove it is a draft. Throws
   * `PreviewError` when it cannot be shown: the caller reports "QA unavailable", never "passed".
   */
  preview?: PreviewAuth;
};

const DEBUG = process.env.QA_DEBUG === "1";
const tick = (label: string, t: number) => DEBUG && console.error(`  [qa] ${label} ${Date.now() - t}ms`);
const slugOf = (p: string) => (p === "/" || p === "" ? "" : p.replace(/^\/|\/$/g, ""));
const fileOf = (p: string) => slugOf(p).replace(/[^a-z0-9-]+/gi, "_") || "home";

const INIT_SCRIPT = `(() => {
  const q = (window.__qa = { cls: 0, lcp: null, fcp: null });
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) q.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
  try { new PerformanceObserver((l) => { const es = l.getEntries(); q.lcp = es[es.length - 1].startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) {}
  // Every CSP violation the document reports while its scripts run (the parts runtime and the tenant's own site.js included). Capture phase,
  // registered before any page script: the event is the browser's own record of what the policy blocked.
  q.csp = [];
  try { document.addEventListener('securitypolicyviolation', (e) => { if (q.csp.length < 50) q.csp.push({ directive: e.effectiveDirective || e.violatedDirective || 'unknown', blocked: e.blockedURI || 'inline', file: e.sourceFile || undefined, line: e.lineNumber || undefined, sample: e.sample || undefined }); }, true); } catch (e) {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') q.fcp = e.startTime; }).observe({ type: 'paint', buffered: true }); } catch (e) {}
})();`;

/** Exported for tests: `deps` swaps the socket-level lookup of the Node-side fetch. */
export async function installImageCache(page: Page, origin: string, dir: string, policy: NetPolicy, deps: Pick<SafeFetchOptions, "lookup" | "maxHops"> = {}) {
  mkdirSync(dir, { recursive: true });
  await page.route(
    (u) => u.origin !== origin && !/^(data|blob):/.test(u.href),
    async (route) => {
      const req = route.request();
      if (req.resourceType() !== "image" && req.resourceType() !== "font") return route.fallback();
      if (!(await policy.allows(req.url()))) return route.abort("blockedbyclient");
      const key = createHash("sha1").update(req.url()).digest("hex");
      const meta = path.join(dir, key + ".json");
      const body = path.join(dir, key + ".bin");
      if (existsSync(meta) && existsSync(body)) {
        const m = JSON.parse(readFileSync(meta, "utf8")) as { status: number; contentType: string };
        return route.fulfill({ status: m.status, contentType: m.contentType, body: readFileSync(body) });
      }
      try {
        // never `route.fetch()`: it follows redirects inside Node, past the egress policy. safeFetch vets every hop.
        const res = await safeFetch(req.url(), { policy, timeoutMs: 15000, headers: req.headers(), ...deps });
        if (!res.ok) return route.abort("blockedbyclient");
        if (res.status < 400) {
          writeFileSync(body, res.body);
          writeFileSync(meta, JSON.stringify({ status: res.status, contentType: res.headers["content-type"] ?? "application/octet-stream", url: req.url() }));
        }
        return route.fulfill({ status: res.status, contentType: res.headers["content-type"] ?? "application/octet-stream", body: res.body });
      } catch {
        return route.abort();
      }
    },
  );
}

async function settle(page: Page, viewport: Viewport) {
  await page.waitForLoadState("networkidle", { timeout: 2500 }).catch(() => undefined);
  // scroll through so lazy images load and layout shifts surface, then return to the top
  const h = await page.evaluate("document.documentElement.scrollHeight") as number;
  for (let y = 0; y < h; y += Math.max(300, viewport.height - 100)) {
    await page.evaluate(`window.scrollTo({ top: ${y}, behavior: "instant" })`);
    await page.waitForTimeout(40);
  }
  await page.waitForLoadState("networkidle", { timeout: 1500 }).catch(() => undefined);
  await page.evaluate("document.fonts && document.fonts.ready").catch(() => undefined);
  await page.evaluate('window.scrollTo({ top: 0, behavior: "instant" })');
  await page.waitForTimeout(250);
}

/**
 * `request.sizes()` waits for the request to finish, and a response the worker fulfilled itself with `Cache-Control: no-store` (the renderer's
 * own checkout and form endpoints) is never reported as finished: the call would wait forever and the whole run with it. A size is a nicety, so
 * a request that does not report one in a moment is treated as "never completed" (the caller already handles that).
 */
const SIZES_TIMEOUT_MS = 1500;
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timed out")), ms)));
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

function xhrBytes(n: { transfer: number; body: number }) {
  return n.transfer > 0 ? n.transfer : n.body;
}

export async function runQa(opts: QaOptions): Promise<QaReport> {
  const started = Date.now();
  const viewports = opts.viewports ?? DEFAULT_VIEWPORTS;
  const budget: Budget = { ...DEFAULT_BUDGET, ...opts.budget };
  const base = new URL(new URL(opts.baseUrl).origin); // the origin only: a path, query or token on the input is never used
  const preview = opts.preview;
  const pageUrl = (p: string) => (preview ? withPreviewFlag(new URL(p, base)) : new URL(p, base).href);
  const policy = new NetPolicy([base.origin]);
  const ownBrowser = !opts.browser;
  // One exchange per job, not per viewport (with PREVIEW_SINGLE_USE a second exchange of the same token is refused), and before
  // Chromium starts: a token the renderer refuses fails fast and cheaply.
  const previewCookie = preview ? await exchangePreview(base, preview) : undefined;
  const browser = typeof opts.browser === "function" ? await opts.browser() : (opts.browser ?? (await launchBrowser()));
  const axeSource = readFileSync(require_.resolve("axe-core/axe.min.js"), "utf8");
  const all: Finding[] = [];
  const vpReports: ViewportReport[] = [];
  const statusCache = new Map<string, number>();
  let pagePaths: string[] = opts.pages ?? ["/"];
  let discovered = !!opts.pages;
  if (opts.outDir) mkdirSync(opts.outDir, { recursive: true });

  try {
    const offOrigin = new Set<string>(); // origins a redirect from the render origin pointed at (never followed)
    let isBundle = false; // learnt from the first page: bundle sites mark every section `data-luran-section`
    // The main viewports first; then the overflow-only widths, which depend on what the first page turned out to be.
    const plan: { vp: Viewport; overflowOnly: boolean }[] = viewports.map((v) => ({ vp: v, overflowOnly: false }));
    let probesAdded = false;
    for (let i = 0; i < plan.length || !probesAdded; i++) {
      if (i === plan.length) {
        probesAdded = true;
        const widths = (opts.overflowWidths ?? (isBundle ? [390] : [])).filter((w) => !viewports.some((v) => v.width === w));
        for (const w of widths) plan.push({ vp: { width: w, height: 844, name: "overflow-probe" }, overflowOnly: true });
        if (i === plan.length) break;
      }
      const { vp, overflowOnly } = plan[i];
      const ctx = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: 1,
        isMobile: vp.width <= 480,
        hasTouch: vp.width <= 480,
        reducedMotion: "reduce",
        ignoreHTTPSErrors: true,
      });
      if (previewCookie) await ctx.addCookies([cookieForContext(previewCookie, base)]);
      // Egress policy: nothing but the site under test and public hosts (see net-policy.ts). Only the FIRST URL of a request chain is
      // routed; the render origin is therefore fetched in Node (below) so that no redirect is ever followed by Chromium.
      // Cross-origin GET/HEAD requests are fetched by the worker itself (safeFetch: every hop vetted, connection pinned to a
      // public address) and handed to the page, so Chromium never opens a socket to a tenant-influenced host; a DNS answer
      // that changes between the check and the connection cannot reach the browser. Other methods to another origin are refused (below).
      await ctx.route("**/*", async (route) => {
        const req = route.request();
        const url = req.url();
        if (!(await policy.allows(url))) return route.abort("blockedbyclient");
        const u = new URL(url);
        // The render origin is fetched by the worker in Node, one hop at a time. Chromium therefore never opens a connection to it,
        // and never follows a redirect off it: Chromium follows a redirect it is handed by itself, WITHOUT asking this handler again
        // (so `route.fallback` headers and this policy would not apply to the later hops). Redirects that stay on the render origin are
        // followed here; one that leaves it (a published site with a custom domain answers a 308 to it) ends the request.
        if (u.origin === base.origin) {
          const out = await renderFetchFollowing(base, u, {
            method: req.method(),
            body: req.postDataBuffer(),
            headersFor: async () => {
              const headers: Record<string, string> = { ...req.headers() };
              // Chromium would label a sub-request of the page itself `Sec-Fetch-Site: same-origin`, and the renderer's own endpoints (the form's
              // /start and submit) trust that label. The worker makes the request now, so it says what is true. It does NOT add `Sec-Fetch-Dest`:
              // a navigation says nothing, which is how the renderer's iframe rule lets the worker's draft loads through.
              if (!req.isNavigationRequest()) headers["sec-fetch-site"] = "same-origin";
              const jar = await ctx.cookies(base.origin);
              if (jar.length) headers.cookie = jar.map((c) => `${c.name}=${c.value}`).join("; ");
              return headers;
            },
          });
          if (out.kind === "off-origin") {
            offOrigin.add(out.location.origin);
            return route.abort("blockedbyclient");
          }
          if (out.kind === "failed") return route.abort("failed");
          return route.fulfill({ status: out.res.status, headers: out.res.headers as Record<string, string>, body: out.res.body });
        }
        if (!/^https?:$/.test(u.protocol)) return route.fallback(); // data:, blob:, about: (the policy has allowed them)
        // A POST (beacon, form) to another origin would go to Chromium's own network stack, which follows a 307/308 by itself to an
        // address nobody vetted. A QA crawl does not need to send data to third parties, so it is refused, not passed through.
        if (req.method() !== "GET" && req.method() !== "HEAD") return route.abort("blockedbyclient");
        const res = await safeFetch(url, { policy, method: req.method() as "GET" | "HEAD", headers: req.headers(), timeoutMs: 20000 });
        if (!res.ok) return route.abort("blockedbyclient");
        return route.fulfill({ status: res.status, headers: res.headers, body: res.body });
      });
      const vpReport: ViewportReport = { viewport: vp, pages: [] };
      try {
        for (let pi = 0; pi < pagePaths.length && pi < (opts.maxPages ?? 6); pi++) {
          const pagePath = pagePaths[pi];
          const slug = slugOf(pagePath);
          const page = await ctx.newPage();
          const records: { req: import("playwright-core").Request; res?: import("playwright-core").Response; status: number; type: string; failed?: string }[] = [];
          const consoleRecords: ConsoleRecord[] = [];
          const cspConsole: string[] = [];
          page.on("console", (m) => {
            if (m.type() !== "error") return;
            consoleRecords.push({ kind: "console", text: m.text() });
            if (cspConsole.length < 50) cspConsole.push(m.text());
          });
          page.on("pageerror", (e) => consoleRecords.push({ kind: "pageerror", text: e.message }));
          page.on("response", (r) => records.push({ req: r.request(), res: r, status: r.status(), type: r.request().resourceType() }));
          page.on("requestfailed", (r) => records.push({ req: r, status: 0, type: r.resourceType(), failed: r.failure()?.errorText ?? "failed" }));
          await page.addInitScript(INIT_SCRIPT);
          // Playwright runs the LAST registered matching route first, so mocks (prepare) go after the image cache
          if (opts.imageCacheDir) await installImageCache(page, base.origin, opts.imageCacheDir, policy);
          if (opts.prepare) await opts.prepare(page);

          const t0 = Date.now();
          let navStatus = 0;
          try {
            const res = await page.goto(pageUrl(pagePath), { waitUntil: "load", timeout: 30000 });
            navStatus = res?.status() ?? 0;
          } catch (e) {
            const moved = offOrigin.size ? ` The site redirects to ${[...offOrigin].join(", ")}; check that address instead (the worker does not follow a redirect off the address it was given).` : "";
            all.push({ code: "QA_PAGE_LOAD_FAILED", severity: "error", message: `The page "/${slug}" did not load: ${redactSecrets((e as Error).message).slice(0, 120)}${moved}`, viewports: [vp.width], page: slug });
            await page.close();
            continue;
          }
          if (navStatus >= 400 || navStatus === 0) {
            all.push({ code: "QA_PAGE_LOAD_FAILED", severity: "error", message: `The page "/${slug}" returned ${navStatus}.`, viewports: [vp.width], page: slug, detail: { status: navStatus } });
            await page.close();
            continue;
          }
          tick("goto", t0);
          // A verdict about the wrong page is worse than none: the draft marks itself (`data-preview`), and a published or
          // status page does not. Refuse to go on when the renderer did not hand the draft over.
          // spec drafts carry `data-preview="1"`; a bundle draft is the only bundle page that loads the preview bridge (src/bundle/assemble.ts)
          if (preview && !(await page.evaluate("!!document.querySelector('[data-preview=\"1\"], script[src$=\"/_luran/preview-bridge.js\"]')"))) {
            await page.close();
            throw new PreviewError(`the renderer did not show the draft for "/${slug}" (it showed the published page or a status page)`);
          }
          await settle(page, vp);
          tick("settle", t0);
          const loadMs = Date.now() - t0;
          // CSP violations are read now, before anything the WORKER does to the page (axe, the contrast style tag): only what the site did.
          const cspEvents = (await page.evaluate("window.__qa.csp || []").catch(() => [])) as Omit<CspRecord, "source">[];
          const csp = mergeCsp(
            cspEvents.map((e) => ({ ...e, source: "event" as const })),
            cspConsole,
          );
          if (!isBundle && (await page.evaluate("!!document.querySelector('[data-luran-section]')").catch(() => false))) isBundle = true;
          if (opts.mutateDom) await opts.mutateDom(page);

          if (overflowOnly) {
            // a probe width: sideways overflow only, nothing else is measured or reported for it
            const rawProbe = (await page.evaluate(COLLECT_SCRIPT)) as RawPage;
            rawProbe.pageSlug = slug;
            all.push(...overflowFindings(rawProbe, { viewportWidth: vp.width, page: slug }));
            await page.close();
            continue;
          }

          const raw = (await page.evaluate(COLLECT_SCRIPT)) as RawPage;
          raw.pageSlug = slug;
          tick("collect", t0);

          // network sizes (after settle so every response has finished)
          const net: NetworkRecord[] = [];
          for (const r of records) {
            let body = 0;
            let transfer = 0;
            try {
              const s = await withTimeout(r.req.sizes(), SIZES_TIMEOUT_MS);
              body = s.responseBodySize;
              transfer = s.responseBodySize + s.responseHeadersSize;
            } catch {
              /* request never completed */
            }
            // mocked/cached responses report no wire size; fall back to the body we actually received
            if (body === 0 && r.res && r.status === 200 && r.type === "image") body = (await r.res.body().catch(() => Buffer.alloc(0))).length;
            net.push({ url: r.req.url(), status: r.status, type: r.type, bytes: xhrBytes({ transfer, body }), failed: r.failed });
          }

          // contrast: pixels behind the text
          let samples: Map<number, Rgba[]> | undefined;
          if (!opts.skipPixelContrast && raw.texts.length) {
            const style = await page.addStyleTag({ content: HIDE_TEXT_CSS });
            const buf = await page.screenshot({ fullPage: true, type: "png" });
            await style.evaluate((el) => (el as unknown as { remove(): void }).remove());
            const bmp = decodePng(buf);
            samples = new Map();
            raw.texts.forEach((t, i) => {
              if (t.fixed && t.rect.y + t.rect.h > vp.height) return; // fixed bottom UI: page coordinates are not valid
              // the edge gutter (if any) is reported by QA_EDGE_GUTTER; do not also blame the text that touches it
              const l = Math.max(t.rect.x, raw.body?.left ?? 0);
              const r = Math.min(t.rect.x + t.rect.w, raw.body?.right ?? vp.width);
              if (r - l < 2) return;
              const px = samplePixels(bmp, { ...t.rect, x: l, w: r - l });
              if (px.length) samples!.set(i, px);
            });
          }
          // DOM colour fallback for browsers/pages where sampling is skipped
          for (const t of raw.texts) if (!t.bg) t.bg = null;

          tick("contrast", t0);
          let axe: AxeViolation[] = [];
          if (!opts.skipAxe) {
            await page.evaluate(axeSource);
            axe = (await page.evaluate(`axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a','wcag2aa','wcag21a','wcag21aa','best-practice'] }, rules: { ${AXE_SKIP_RULES.map((r) => `'${r}': { enabled: false }`).join(", ")} }, resultTypes: ['violations'] }).then(r => r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, tags: v.tags, nodes: v.nodes.map(n => ({ target: n.target })) })))`)) as AxeViolation[];
          }

          tick("axe", t0);
          const q = (await page.evaluate("window.__qa")) as { cls: number; lcp: number | null; fcp: number | null };
          const total = net.reduce((s, n) => s + n.bytes, 0);
          const metrics: PageMetrics = {
            cls: Math.round(q.cls * 1000) / 1000,
            lcpMs: q.lcp,
            fcpMs: q.fcp,
            requests: net.length,
            transferBytes: total,
            imageBytes: net.filter((n) => n.type === "image").reduce((s, n) => s + n.bytes, 0),
            jsBytes: net.filter((n) => n.type === "script").reduce((s, n) => s + n.bytes, 0),
            domNodes: raw.nodeCount,
            loadMs,
          };

          // link status: internal always, external on request
          const toProbe = [...new Set(raw.links.filter((l) => /^https?:/i.test(l.href) && (l.internal || opts.checkExternalLinks)).map((l) => l.href.split("#")[0]))].filter((u) => !statusCache.has(u));
          const internal = toProbe.filter((u) => new URL(u).origin === base.origin);
          const external = toProbe.filter((u) => new URL(u).origin !== base.origin);
          // On a draft, an internal link is probed as the draft (with the cookie, `?preview=1`): the published
          // site, or the status page of an unpublished one, would call every link of a new page broken.
          const trusted = preview && previewCookie ? { trustedHeaders: { cookie: `${previewCookie.name}=${previewCookie.value}` }, rewriteTrusted: withPreviewFlag } : {};
          for (const [u, s] of await probeAll(internal, { trustedOrigin: base.origin, ...trusted })) statusCache.set(u, s);
          for (const [u, s] of await probeAll(external, { external: true, trustedOrigin: base.origin })) statusCache.set(u, s);

          tick("links", t0);
          const findings = analyzePage({ raw, net, console: consoleRecords, csp, metrics, axe, samples, linkStatuses: statusCache, budget });
          all.push(...findings);

          let shot: string | undefined;
          if (opts.outDir) {
            shot = path.join(opts.outDir, `${vp.width}-${fileOf(pagePath)}.png`);
            await page.screenshot({ path: shot, fullPage: true });
          }
          tick("shot", t0);
          vpReport.pages.push({ slug, screenshot: shot, metrics, findingCount: findings.length, sections: raw.sections, pageHeight: raw.docScrollHeight });

          if (!discovered && pi === 0) {
            const found = [...new Set(raw.links.filter((l) => l.internal).map((l) => { try { return new URL(l.href).pathname; } catch { return ""; } }))].filter((p) => p && p !== "/" && !/\.[a-z0-9]{2,5}$/i.test(p) && !p.startsWith("/_next") && !p.startsWith("/api"));
            pagePaths = ["/", ...found].slice(0, opts.maxPages ?? 6);
            discovered = true;
          }
          await page.close();
        }
      } finally {
        await ctx.close();
      }
      if (!overflowOnly) vpReports.push(vpReport); // a probe width reports findings only: the response lists the viewports that were fully measured
    }
  } finally {
    if (ownBrowser) await browser.close();
  }

  const findings = mergeFindings(all);
  const version = JSON.parse(readFileSync(require_.resolve("playwright-core/package.json"), "utf8")).version;
  return {
    id: opts.id ?? `qa-${Date.now().toString(36)}`,
    target: `${base.origin}/`,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    viewports: vpReports,
    findings,
    summary: summarize(findings),
    blocked: isBlocked(findings),
    notVerified: [
      "Mobile network and CPU throttling are not applied: timings and LCP are local-network numbers; byte and request counts are the reliable performance signals.",
      "Contrast is measured from a pixel grid behind each text box (30 points, worst 10th percentile); text with a transparent fill (gradient text) is skipped.",
      ...(opts.checkExternalLinks ? [] : ["External links were not probed (only internal links and anchors)."]),
      ...(preview ? ["This is the draft in the editor's preview mode: the chat widget is not injected and scroll-reveal animations are off, so layout shifts and timing caused by those are not measured."] : []),
      "Keyboard order, visible focus and screen-reader reading order are only covered by the axe rules that can run in a static page.",
      "Whether copy is accurate, well written or on brand is not checked here; that is the visual critique and the claim-grounding linter.",
    ],
    tools: { playwright: String(version), axe: JSON.parse(readFileSync(require_.resolve("axe-core/package.json"), "utf8")).version, browser: "chromium" },
  };
}

