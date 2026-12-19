/**
 * Evidence runner for form submission and the "Report this site" link (docs/sop/renderer-forms-report.md).
 *
 * Starts, on loopback: the mock public API (4010), the PRODUCTION renderer (`next start`, 3120, API mode) and a tiny
 * edge on 3121 that sets X-Real-IP the way our real edge does. Then drives headless Chrome through three real sites:
 *   - states at 375 / 768 / 1280 px (empty, field errors, rate limited, sent) with screenshots
 *   - axe-core (WCAG 2.x A/AA + best practice) on the page in every state
 *   - keyboard: every stop in the form shows a focus ring, the honeypot is never a stop, first invalid field is focused
 *   - the real request/response of each outcome, captured verbatim into <out>/captures/
 *   - one entry per view even when the same view retries (Idempotency-Key)
 *
 *   npx tsx scripts/forms-evidence.ts --out docs/evidence/forms        (needs `npm run build` first)
 */
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, type Page, type Response } from "playwright-core";
import { createMockApi } from "../src/api/mock-server";

const arg = (n: string, d?: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg("out", "docs/evidence/forms")!;
const REND = 3120, EDGE = 3121, API = 4010;
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AXE = readFileSync(path.resolve("node_modules/axe-core/axe.min.js"), "utf8");
const NAME_SHIM = "window.__name = (f) => f;";
const WIDTHS = [375, 768, 1280];

type Case = { site: string; path: string; key: string; fill: Record<string, string>; bad: Record<string, string>; checks?: Record<string, boolean> };
const CASES: Case[] = [
  { site: "glow-salon", path: "/", key: "booking", fill: { name: "Ada Example", phone: "0801 234 5678", service: "Silk press", date: "2026-12-30", message: "Afternoon please" }, bad: { phone: "abc" } },
  { site: "adebayo-fashion", path: "/bespoke", key: "quote", fill: { name: "Tunde Example", phone: "0802 345 6789", email: "tunde@example.com", details: "Agbada for a wedding on the 20th", fabric_ready: "on" }, bad: { email: "tunde@localhost" } },
  { site: "mama-nkechi-kitchen", path: "/menu", key: "order", fill: { name: "Chioma Example", phone: "0803 456 7890", items: "2 trays of jollof and small chops", guests: "30" }, bad: { phone: "12" } },
];

async function settle(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))), new Promise((r) => setTimeout(r, 4000))]).then(() => undefined));
  await page.waitForTimeout(250);
}

async function axeRun(page: Page) {
  await page.evaluate(AXE);
  return page.evaluate(async () => {
    // @ts-expect-error injected
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v: { id: string; help: string; nodes: { target: unknown[]; html: string }[] }) => `${v.id}: ${v.help} :: ${v.nodes[0]?.target?.join(" ")} :: ${v.nodes[0]?.html?.slice(0, 100)}`);
  }) as Promise<string[]>;
}

async function fillForm(page: Page, values: Record<string, string>) {
  for (const [name, v] of Object.entries(values)) {
    const el = page.locator(`.lform [name="${name}"]`);
    const tag = await el.evaluate((e) => e.tagName.toLowerCase());
    const type = await el.evaluate((e) => (e as HTMLInputElement).type);
    if (type === "checkbox") await el.setChecked(v === "on");
    else if (tag === "select") await el.selectOption(v);
    else await el.fill(v);
  }
}

function startEdge() {
  // Stands in for our real edge: sets the one header the renderer trusts, overwriting anything the browser sent.
  const s = createServer((req, res) => {
    const headers = { ...req.headers, "x-real-ip": "203.0.113.50" };
    const up = httpRequest({ host: "127.0.0.1", port: REND, path: req.url, method: req.method, headers }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
    up.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  return new Promise<typeof s>((r) => s.listen(EDGE, "127.0.0.1", () => r(s)));
}

async function main() {
  mkdirSync(path.join(OUT, "screens"), { recursive: true });
  mkdirSync(path.join(OUT, "captures"), { recursive: true });
  const api = createMockApi({ port: API });
  await api.listen();
  const rend = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(REND)], {
    env: { ...process.env, NODE_ENV: "production", SITES_SOURCE: "api", LURAN_API_BASE: `http://127.0.0.1:${API}/api/v1`, RENDERER_KEY: "mock-renderer-key", SITES_DOMAIN: "localhost", SITES_INSECURE_ORIGIN: "1", RENDERER_CLIENT_IP_HEADER: "x-real-ip", LURAN_LOCAL_VERIFY: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  rend.stdout.on("data", (d) => (log += d));
  rend.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 60 && !/Ready|started server/i.test(log); i++) await new Promise((r) => setTimeout(r, 500));
  const edge = await startEdge();
  const browser = await chromium.launch({ executablePath: CHROME, args: [`--host-resolver-rules=MAP *.localhost 127.0.0.1`] });
  const summary: Record<string, unknown>[] = [];
  const problems: string[] = [];
  let capN = 0;
  const reset = () => fetch(`http://127.0.0.1:${API}/__mock/reset-limits`, { method: "POST", body: "{}" });
  const entries = async () => (await (await fetch(`http://127.0.0.1:${API}/__mock/entries`)).json()) as unknown[];
  const capture = async (name: string, r: Response) => {
    const req = r.request();
    const h = req.headers();
    const body = await r.text();
    const file = `captures/${String(++capN).padStart(2, "0")}-${name}.json`;
    writeFileSync(path.join(OUT, file), JSON.stringify({
      request: { method: req.method(), url: req.url().replace(/^http:\/\/[^/]+/, "http://<site-host>"), headers: { "content-type": h["content-type"], "idempotency-key": h["idempotency-key"] ? "<per-view uuid>" : undefined, "sec-fetch-site": h["sec-fetch-site"], origin: h["origin"]?.replace(/^http:\/\/[^/]+/, "http://<site-host>") }, body: JSON.parse(req.postData() ?? "null") },
      response: { status: r.status(), headers: Object.fromEntries(["content-type", "cache-control", "retry-after", "x-robots-tag"].map((k) => [k, r.headers()[k]]).filter(([, v]) => v)), body: body ? JSON.parse(body) : null },
    }, null, 2) + "\n");
    return file;
  };

  try {
    for (const c of CASES.filter((x) => !arg("only") || x.site === arg("only"))) {
      await reset();
      const before = (await entries()).length;
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      await ctx.addInitScript(NAME_SHIM);
      const page = await ctx.newPage();
      const consoleErrors: string[] = [];
      page.on("console", (m) => { if ((m.type() === "error" || m.type() === "warning") && !m.text().includes("net::ERR_") && !/status of 4\d\d/.test(m.text())) /* 4xx are the error states under test */ consoleErrors.push(`${m.type()}: ${m.text().slice(0, 160)}`); });
      page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${String(e).slice(0, 160)}`));
      const url = `http://${c.site}.localhost:${EDGE}${c.path}`;
      const res: Record<string, unknown> = { site: c.site, form: c.key };

      // ---- the three widths: empty state screenshot + axe
      for (const w of WIDTHS) {
        await page.setViewportSize({ width: w, height: 900 });
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
        await settle(page);
        const sec = page.locator('section[data-section-type="form"]');
        if ((await sec.count()) !== 1) { problems.push(`${c.site}: expected exactly one form section, got ${await sec.count()}`); continue; }
        await sec.scrollIntoViewIfNeeded();
        await page.waitForTimeout(300);
        await sec.screenshot({ path: path.join(OUT, `screens/${c.site}-form-empty-${w}.jpg`), type: "jpeg", quality: 70 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        const v = await axeRun(page);
        res[`axe_${w}`] = v;
        if (v.length) problems.push(`${c.site} @${w} axe: ${v.join(" | ")}`);
        if (overflow) problems.push(`${c.site} @${w}: horizontal overflow`);
      }

      // ---- keyboard at 1280: focus ring on every stop inside the form, honeypot never a stop
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await settle(page);
      await page.locator(".lform").first().scrollIntoViewIfNeeded();
      await page.locator(".lform").evaluate((f) => (f.querySelector("input,select,textarea") as HTMLElement).focus());
      const stops: { name: string; ring: boolean }[] = [];
      for (let i = 0; i < 20; i++) {
        const s = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el || !el.closest(".lform")) return null;
          const cs = getComputedStyle(el);
          return { name: el.getAttribute("name") ?? el.tagName.toLowerCase(), ring: cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0 };
        });
        if (!s) break;
        stops.push(s);
        await page.keyboard.press("Tab");
      }
      res.keyboard = { stops: stops.map((s) => s.name), withoutRing: [...new Set(stops.map((s) => s.name))].filter((n) => !stops.some((s) => s.name === n && s.ring)), honeypotReached: stops.some((s) => s.name === "website") };
      if ((res.keyboard as { withoutRing: string[] }).withoutRing.length || stops.some((s) => s.name === "website") || stops.length < 3) problems.push(`${c.site}: keyboard ${JSON.stringify(res.keyboard)}`);
      res.honeypot = await page.locator('.lform [name="website"]').evaluate((e) => { const r = e.getBoundingClientRect(); return { offscreen: r.right < 0 || r.left < -1000, ariaHidden: e.closest("[aria-hidden]")?.getAttribute("aria-hidden"), tabIndex: (e as HTMLInputElement).tabIndex }; });

      // ---- server-side field errors (the value passes the browser's own checks, the API rejects it)
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await settle(page);
      await fillForm(page, { ...c.fill, ...c.bad });
      const r422 = page.waitForResponse((r) => r.url().includes("/_luran/forms/"));
      await page.locator(".lform button[type=submit]").click();
      const resp422 = await r422;
      await capture("field-errors-422", resp422);
      await page.waitForSelector(".lform__err");
      res.errorsShown = await page.locator(".lform__err").allTextContents();
      res.focusAfterError = await page.evaluate(() => document.activeElement?.getAttribute("name"));
      res.ariaInvalid = await page.locator('.lform [aria-invalid="true"]').count();
      await page.locator(".lform").first().scrollIntoViewIfNeeded();
      await page.locator("section[data-section-type=form]").screenshot({ path: path.join(OUT, `screens/${c.site}-form-errors-1280.jpg`), type: "jpeg", quality: 70 });
      const vErr = await axeRun(page);
      if (vErr.length) problems.push(`${c.site} errors-state axe: ${vErr.join(" | ")}`);
      if (resp422.status() !== 422 || (res.errorsShown as string[]).length === 0 || res.ariaInvalid === 0) problems.push(`${c.site}: field errors not shown`);

      // ---- success (fix the value, resend: same view, so the SAME idempotency key: an earlier failure must not store anything)
      await fillForm(page, c.fill);
      const r202 = page.waitForResponse((r) => r.url().includes("/_luran/forms/"));
      await page.locator(".lform button[type=submit]").click();
      const resp202 = await r202;
      const f202 = await capture("sent-202", resp202);
      await page.waitForSelector(".lform--sent");
      res.sentMessage = await page.locator(".lform__done").textContent();
      await page.locator("section[data-section-type=form]").screenshot({ path: path.join(OUT, `screens/${c.site}-form-sent-1280.jpg`), type: "jpeg", quality: 70 });
      const vSent = await axeRun(page);
      if (vSent.length) problems.push(`${c.site} sent-state axe: ${vSent.join(" | ")}`);
      res.storedAfterSuccess = (await entries()).length - before;
      if (resp202.status() !== 202 || res.storedAfterSuccess !== 1) problems.push(`${c.site}: expected 202 and exactly one stored entry (${f202}, stored ${res.storedAfterSuccess})`);

      // ---- retry of the same view with the same key stores nothing new (simulated lost response)
      const key = resp202.request().headers()["idempotency-key"];
      const body = resp202.request().postData();
      const dup = await page.evaluate(async ({ k, b, key }) => { const r = await fetch(`/_luran/forms/${k}`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: b }); return r.status; }, { k: c.key, b: body, key });
      res.retrySameKey = { status: dup, storedTotal: (await entries()).length - before };
      if (dup !== 202 || res.retrySameKey && (res.retrySameKey as { storedTotal: number }).storedTotal !== 1) problems.push(`${c.site}: retry stored a second entry`);

      // ---- rate limit: the 6th submission from one visitor in a minute is 429 with Retry-After, and the UI says so
      await reset();
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await settle(page);
      const pre: number[] = [];
      for (let i = 0; i < 5; i++) pre.push(await page.evaluate(async ({ k, b, i }) => (await fetch(`/_luran/forms/${k}`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": `evidence-limit-${i}-0000` }, body: b })).status, { k: c.key, b: body, i }));
      res.priorStatuses = pre;
      await fillForm(page, c.fill);
      const r429 = page.waitForResponse((r) => r.url().includes("/_luran/forms/"));
      await page.locator(".lform button[type=submit]").click();
      const resp429 = await r429;
      await capture("rate-limited-429", resp429);
      await page.waitForSelector(".lform__msg:not(:empty)");
      res.rateLimit = { status: resp429.status(), retryAfter: resp429.headers()["retry-after"], text: await page.locator(".lform__msg").textContent(), valuesKept: await page.locator('.lform [name="name"]').inputValue() };
      await page.locator("section[data-section-type=form]").screenshot({ path: path.join(OUT, `screens/${c.site}-form-limited-1280.jpg`), type: "jpeg", quality: 70 });
      if (resp429.status() !== 429 || !resp429.headers()["retry-after"] || !(res.rateLimit as { valuesKept: string }).valuesKept) problems.push(`${c.site}: rate limit behaviour`);

      // ---- sent screenshots at the other widths
      for (const w of [375, 768]) {
        await reset();
        await page.setViewportSize({ width: w, height: 900 });
        await page.goto(url, { waitUntil: "domcontentloaded" });
        await settle(page);
        await fillForm(page, c.fill);
        await page.locator(".lform button[type=submit]").click();
        await page.waitForSelector(".lform--sent");
        await page.locator("section[data-section-type=form]").screenshot({ path: path.join(OUT, `screens/${c.site}-form-sent-${w}.jpg`), type: "jpeg", quality: 70 });
      }

      // ---- report link
      await page.goto(url, { waitUntil: "domcontentloaded" });
      const link = page.locator("a.ftr__report");
      res.reportLink = { count: await link.count(), href: await link.getAttribute("href"), rel: await link.getAttribute("rel"), target: await link.getAttribute("target"), height: Math.round((await link.boundingBox())?.height ?? 0) };
      if ((res.reportLink as { href: string }).href !== `https://luranai.com/report-site?site=${c.site}.localhost`) problems.push(`${c.site}: report link ${JSON.stringify(res.reportLink)}`);
      res.consoleErrors = consoleErrors;
      if (consoleErrors.length) problems.push(`${c.site}: console ${consoleErrors.join(" | ")}`);
      summary.push(res);
      console.log(problems.filter((p) => p.startsWith(c.site)).join("\n"));
      console.log(`${c.site}: ok=${!problems.some((p) => p.startsWith(c.site))} stops=${(res.keyboard as { stops: string[] }).stops.length} errors=${(res.errorsShown as string[]).length} stored=${res.storedAfterSuccess}`);
      await ctx.close();
    }

    // ---- boundary checks that need no browser interaction (headers a browser sets, which page JS cannot forge)
    const base = `http://glow-salon.localhost:${EDGE}/_luran/forms/booking`;
    const hdr = (h: Record<string, string>) => ({ "content-type": "application/json", ...h });
    const b = JSON.stringify({ fields: { name: "A" } });
    const post = (h: Record<string, string>, bd = b) => fetch(base, { method: "POST", headers: hdr(h), body: bd });
    const boundary: Record<string, unknown> = {};
    boundary.crossSite = (await post({ "sec-fetch-site": "cross-site", origin: "http://evil.example" })).status;
    boundary.noOrigin = (await post({})).status;
    boundary.get = (await fetch(base)).status;
    boundary.textPlain = (await fetch(base, { method: "POST", headers: { "sec-fetch-site": "same-origin", "content-type": "text/plain" }, body: "x" })).status;
    boundary.tooBig = (await post({ "sec-fetch-site": "same-origin" }, JSON.stringify({ fields: { name: "x".repeat(17000) } }))).status;
    boundary.unknownForm = (await fetch(`http://glow-salon.localhost:${EDGE}/_luran/forms/nope`, { method: "POST", headers: hdr({ "sec-fetch-site": "same-origin" }), body: b })).status;
    boundary.otherHostUnknown = (await fetch(`http://nobody.localhost:${EDGE}/_luran/forms/booking`, { method: "POST", headers: hdr({ "sec-fetch-site": "same-origin" }), body: b })).status;
    boundary.directInternal = (await fetch(`http://glow-salon.localhost:${EDGE}/f/glow-salon.localhost/booking`, { method: "POST", headers: hdr({ "sec-fetch-site": "same-origin" }), body: b })).status;
    boundary.noEdgeHeader = (await fetch(`http://glow-salon.localhost:${REND}/_luran/forms/booking`, { method: "POST", headers: hdr({ "sec-fetch-site": "same-origin" }), body: JSON.stringify({ fields: { name: "A", phone: "0801 234 5678", service: "Silk press", date: "2026-12-30" } }) })).status;
    // The served HTML (before any script runs) has a disabled submit button, so no native submit can happen early.
    const html = await (await fetch(`http://glow-salon.localhost:${EDGE}/`)).text();
    boundary.submitDisabledBeforeScript = /<button type="submit"[^>]*disabled/.test(html) && /method="post"/.test(html);
    if (!boundary.submitDisabledBeforeScript) problems.push("served HTML: submit button is not disabled before hydration");
    // A visitor who forges every IP header still reaches the API with the address our edge set.
    await reset();
    const forged = await fetch(`http://glow-salon.localhost:${EDGE}/_luran/forms/booking`, { method: "POST", headers: hdr({ "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.9", "x-luran-client-ip": "198.51.100.9", forwarded: "for=198.51.100.9", "idempotency-key": "forged-header-check-0001" }), body: JSON.stringify({ fields: { name: "A", phone: "0801 234 5678", service: "Silk press", date: "2026-12-30" } }) });
    const last = ((await entries()) as { ip: string }[]).at(-1);
    boundary.forgedHeadersStatus = forged.status;
    boundary.storedIpAfterForgery = last?.ip;
    if (forged.status !== 202 || last?.ip !== "203.0.113.50") problems.push(`forged IP headers: status ${forged.status}, stored ip ${last?.ip}`);
    summary.push({ boundary });
    const expect: Record<string, number> = { crossSite: 403, noOrigin: 403, get: 405, textPlain: 415, tooBig: 413, unknownForm: 404, otherHostUnknown: 404, directInternal: 404, noEdgeHeader: 400 };
    for (const [k, want] of Object.entries(expect)) if (boundary[k] !== want) problems.push(`boundary ${k}: want ${want} got ${boundary[k]}`);
  } finally {
    await browser.close();
    edge.close();
    rend.kill();
    api.server.close();
  }
  writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ problems, summary }, null, 2) + "\n");
  console.log(problems.length ? `PROBLEMS (${problems.length}):\n- ${problems.join("\n- ")}` : "ALL CHECKS PASSED");
  if (/error/i.test(log.replace(/Failed to type/g, ""))) console.log("renderer log mentioned errors:\n" + log.split("\n").filter((l) => /error/i.test(l)).slice(0, 5).join("\n"));
  process.exit(problems.length ? 1 : 0);
}
main();
