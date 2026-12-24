// Run: npx tsx --test src/bridge/preview-bridge.browser.test.ts      (needs a Chromium; skipped where none is installed)
// The preview bridge with a FAKE PARENT ORIGIN: a "dashboard" page on one origin frames a preview page on another, under the
// preview CSP (frame-ancestors = that dashboard origin). The page under test is served by the renderer's own response builders.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Browser, Page } from "playwright-core";
import { tenantCsp } from "@/api/security-headers";
import { findChromium, launchBrowser } from "../qa/browser";
import { bridgeFileResponse } from "../bundle/parts-serve";
import { assetResponse, documentResponse, type PublishedBundle } from "../bundle/serve";
import { validateBundle } from "../bundle/schema";

const CHROME = { skip: findChromium() ? false : "no Chromium available" };
const BOUND = JSON.parse(readFileSync("fixtures/bound/adebayo-fashion.json", "utf8"));
const HOST = "bridge.sites.test";

let browser: Browser;
const servers: Server[] = [];
let dashboard = "";
let preview = "";
let sibling = "";
let site: PublishedBundle;
let firstId = "";
let lastId = "";

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));
async function send(res: ServerResponse, r: Response, extra: Record<string, string> = {}) {
  res.writeHead(r.status, { ...Object.fromEntries(r.headers.entries()), ...extra });
  res.end(Buffer.from(await r.arrayBuffer()));
}
const load = () => {
  const v = validateBundle(JSON.parse(readFileSync("fixtures/bundles/valid/store-fashion.json", "utf8")).bundle);
  if (!v.ok) throw new Error("corpus");
  return { kind: "published_bundle", siteId: "s", versionId: "v", etag: "e", host: HOST, primaryHost: HOST, publishedAt: null, bundle: v.bundle, partsHash: null, bound: BOUND, plan: { poweredByRequired: false } } as PublishedBundle;
};

before(async () => {
  if (CHROME.skip) return;
  browser = await launchBrowser();
  const mk = (h: Parameters<typeof createServer>[1]) => {
    const s = createServer(h);
    servers.push(s);
    return s;
  };
  // The fake dashboard: frames the preview and a hostile sibling, and records what the preview posts to it.
  const dash = mk((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    if (req.url === "/sibling")
      return void res.end(`<!doctype html><script>setInterval(function(){try{parent.frames[0].postMessage({type:"luran:refresh",id:${JSON.stringify(firstId)}},"*")}catch(e){}},200)</script>`);
    res.end(`<!doctype html><iframe id="p" src="${preview}/?preview=1" width="1000" height="800"></iframe><iframe id="evil" src="${sibling}" width="10" height="10"></iframe>
<script>window.msgs=[];addEventListener("message",function(e){if(e.source===document.getElementById("p").contentWindow)msgs.push({origin:e.origin,data:e.data})});</script>`);
  });
  const dp = await listen(dash);
  dashboard = `http://127.0.0.1:${dp}`;
  // The hostile sibling is on the SAME origin as the dashboard, so the origin check cannot stop it: only the check on the sending window can.
  sibling = `${dashboard}/sibling`;
  const prev = mk(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/_luran/preview-bridge.js") return send(res, bridgeFileResponse());
    if (url.pathname.startsWith("/_luran/")) return send(res, assetResponse(site, url.pathname.slice("/_luran/".length), HOST, true));
    const r = documentResponse(site, url.pathname.split("/").filter(Boolean), { preview: true, parts: { current: null }, host: HOST });
    await send(res, r, { "content-security-policy": tenantCsp(dashboard) });
  });
  preview = `http://localhost:${await listen(prev)}`;
  site = load();
  firstId = site.bundle.pages[0].sections[0].id;
  lastId = site.bundle.pages[0].sections.at(-1)!.id;
});
after(async () => {
  await browser?.close();
  for (const s of servers) s.close();
});

async function open(): Promise<Page> {
  site = load();
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.goto(dashboard + "/");
  await page.waitForFunction(() => (window as unknown as { msgs: unknown[] }).msgs.length > 0, undefined, { timeout: 8000 });
  return page;
}
const msgs = (page: Page) => page.evaluate(() => (window as unknown as { msgs: { origin: string; data: Record<string, unknown> }[] }).msgs);

test("ready: the page and its section ids, posted to the framing origin only", CHROME, async () => {
  const page = await open();
  const [m] = await msgs(page);
  assert.equal(m.origin, preview, "the message really comes from the preview origin");
  assert.equal(m.data.type, "luran:ready");
  assert.equal(m.data.page, "/");
  const inDom = await page.frameLocator("#p").locator("[data-luran-section]").evaluateAll((n) => n.map((e) => (e as HTMLElement).dataset.luranSection));
  assert.deepEqual(m.data.sections, inDom, "every selectable section, layout header and footer included, in page order");
  assert.ok((m.data.sections as string[]).includes(firstId));
  await page.close();
});

test("a click inside a section posts luran:select with its id, page and box, and is not followed", CHROME, async () => {
  const page = await open();
  const frame = page.frameLocator("#p");
  const sec = frame.locator(`[data-luran-section="${firstId}"]`);
  await sec.scrollIntoViewIfNeeded();
  // y: 120, not 20: the store-fashion corpus header is genuinely sticky (68px), and a click at the top edge of a section lands on it
  await sec.click({ position: { x: 20, y: 120 }, noWaitAfter: true });
  await page.waitForFunction(() => (window as unknown as { msgs: { data: { type: string } }[] }).msgs.some((m) => m.data.type === "luran:select"), undefined, { timeout: 5000 });
  const sel = (await msgs(page)).find((m) => m.data.type === "luran:select")!;
  assert.equal(sel.origin, preview);
  assert.equal(sel.data.id, firstId);
  assert.equal(sel.data.page, "/");
  const r = sel.data.rect as { x: number; y: number; width: number; height: number };
  assert.ok(r.width > 100 && r.height > 20, JSON.stringify(r));
  await page.close();
});

test("a link does not navigate while editing; every internal link keeps ?preview=1", CHROME, async () => {
  const page = await open();
  const frame = page.frameLocator("#p");
  const inSection = frame.locator("main [data-luran-section] a[href^='/']").first();
  if (await inSection.count()) {
    await inSection.click({ noWaitAfter: true, timeout: 3000 }).catch(() => {});
    assert.equal(new URL(page.frames().find((f) => f.url().startsWith(preview))!.url()).pathname, "/", "still on the same page");
  }
  const hrefs = await frame.locator("a[href^='/']:not([href^='/_luran/'])").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  assert.ok(hrefs.length > 0);
  for (const h of hrefs) assert.match(h!, /[?&]preview=1/, h!);
  await page.close();
});

test("luran:refresh from the dashboard swaps exactly that section", CHROME, async () => {
  const page = await open();
  const frame = page.frameLocator("#p");
  const before = await frame.locator(`[data-luran-section="${lastId}"]`).innerHTML();
  const edited = site.bundle.pages[0].sections[0] as { html: string };
  edited.html = `<div class="wrap"><h1 id="edited">Edited headline</h1></div>`;
  await page.evaluate((id) => (document.getElementById("p") as HTMLIFrameElement).contentWindow!.postMessage({ type: "luran:refresh", id }, "*"), firstId);
  await frame.locator("#edited").waitFor({ timeout: 5000 });
  assert.equal(await frame.locator("#edited").textContent(), "Edited headline");
  assert.equal(await frame.locator(`[data-luran-section="${lastId}"]`).innerHTML(), before, "other sections are untouched");
  assert.ok((await msgs(page)).some((m) => m.data.type === "luran:refreshed" && m.data.id === firstId));
  await page.close();
});

test("a window that is not the parent cannot drive the preview", CHROME, async () => {
  site = load();
  const edited = site.bundle.pages[0].sections[0] as { html: string };
  // The server's copy of the section differs from the page's only after the page has loaded; the sibling keeps asking for a refresh.
  const page = await browser.newPage();
  await page.goto(dashboard + "/");
  await page.waitForFunction(() => (window as unknown as { msgs: unknown[] }).msgs.length > 0, undefined, { timeout: 8000 });
  edited.html = `<div class="wrap"><h1 id="hijacked">Hijacked</h1></div>`;
  await page.waitForTimeout(1200);
  assert.equal(await page.frameLocator("#p").locator("#hijacked").count(), 0);
  assert.ok(!(await msgs(page)).some((m) => m.data.type === "luran:refreshed"));
  await page.close();
});

test("an unknown section id is answered with an error, not a crash", CHROME, async () => {
  const page = await open();
  await page.evaluate(() => (document.getElementById("p") as HTMLIFrameElement).contentWindow!.postMessage({ type: "luran:refresh", id: "no-such-section" }, "*"));
  await page.waitForFunction(() => (window as unknown as { msgs: { data: { type: string } }[] }).msgs.some((m) => m.data.type === "luran:refresh-error"), undefined, { timeout: 5000 });
  await page.close();
});

const selects = (page: Page) => msgs(page).then((m) => m.filter((x) => x.data.type === "luran:select").map((x) => x.data.id));
const toParent = (page: Page, message: Record<string, unknown>) => page.evaluate((m) => (document.getElementById("p") as HTMLIFrameElement).contentWindow!.postMessage(m, "*"), message);

test("browse mode: nothing is picked, a link in the header is followed, and the new page announces itself", CHROME, async () => {
  const page = await open();
  const frame = page.frameLocator("#p");
  const link = frame.locator("header a[href^='/']:not([href^='/?']):not([href*='#']):not([href^='/_luran/'])").filter({ hasNotText: /^$/ }).first();
  assert.ok(await link.count(), "the corpus header has a link to another page");
  await toParent(page, { type: "luran:mode", mode: "browse" });
  const before = (await msgs(page)).length;
  await link.click({ noWaitAfter: true });
  await page.waitForFunction((n) => (window as unknown as { msgs: unknown[] }).msgs.length > n, before, { timeout: 8000 });
  const all = await msgs(page);
  assert.ok(!all.some((m) => m.data.type === "luran:select"), "a click while browsing is not a selection");
  const ready = all.slice(before).find((m) => m.data.type === "luran:ready")!;
  assert.ok(ready, "the page that was reached sent luran:ready");
  assert.notEqual(ready.data.page, "/", "and it says which page it is");
  await page.close();
});

test("select mode again: the same click picks a section", CHROME, async () => {
  const page = await open();
  const frame = page.frameLocator("#p");
  await toParent(page, { type: "luran:mode", mode: "browse" });
  await toParent(page, { type: "luran:mode", mode: "select" });
  const sec = frame.locator(`[data-luran-section="${firstId}"]`);
  await sec.scrollIntoViewIfNeeded();
  await sec.click({ position: { x: 20, y: 120 }, noWaitAfter: true });
  await page.waitForFunction(() => (window as unknown as { msgs: { data: { type: string } }[] }).msgs.some((m) => m.data.type === "luran:select"), undefined, { timeout: 5000 });
  assert.deepEqual(await selects(page), [firstId]);
  await page.close();
});

test("a click picks the section under the pointer, even when the layout header has a layer that covers the page", CHROME, async () => {
  // A veil in the header, fixed over the whole window: the element that is hit is inside the header, but the header's own box is a strip at the top.
  site = load();
  site.bundle.layout.header!.html += '<div id="veil" style="position:fixed;inset:0;z-index:5"></div>';
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.goto(dashboard + "/");
  await page.waitForFunction(() => (window as unknown as { msgs: unknown[] }).msgs.length > 0, undefined, { timeout: 8000 });
  const frame = page.frameLocator("#p");
  const box = await frame.locator(`[data-luran-section="${firstId}"]`).boundingBox();
  assert.ok(box, "the first section is on screen");
  // The pointer is over the first section, 300px below its top, which is past the sticky header.
  const frameBox = (await page.locator("#p").boundingBox())!;
  await page.mouse.click(frameBox.x + 200, frameBox.y + Math.max(box!.y - frameBox.y, 0) + 300);
  await page.waitForFunction(() => (window as unknown as { msgs: { data: { type: string } }[] }).msgs.some((m) => m.data.type === "luran:select"), undefined, { timeout: 5000 });
  const [picked] = await selects(page);
  assert.notEqual(picked, site.bundle.layout.header!.id, "not the header");
  assert.equal(picked, firstId);
  await page.close();
});
