// Run: npx tsx --test src/blocks/client/luran-prompt.browser.test.ts      (needs a Chromium; skipped where none is installed)
// T7: `Luran.open({prompt})` prefills the first visitor message once. The REAL public/luran-widget.js runs against a fake chat app
// on another origin that says "ready", records every message it receives, and can report a started conversation.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Browser, Page } from "playwright-core";
import { findChromium, launchBrowser } from "../../qa/browser";

const CHROME = { skip: findChromium() ? false : "no Chromium available" };
const WIDGET = readFileSync("public/luran-widget.js", "utf8");

let browser: Browser;
const servers: Server[] = [];
let chat = "";
let site = "";

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as AddressInfo).port)));

before(async () => {
  if (CHROME.skip) return;
  browser = await launchBrowser();
  const api = createServer((req, res) => {
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET" };
    if (req.method === "OPTIONS") return void res.writeHead(204, cors).end();
    if (req.url?.startsWith("/widget/public/config/")) return void res.writeHead(200, { ...cors, "content-type": "application/json" }).end(JSON.stringify({ tenant_id: "t1", position: "bottom-right", primary_color: "#112233", greeting_message: null }));
    // The fake chat app: says ready, forwards everything it is sent to its parent, and relays a message the test asks it to.
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><script>
addEventListener("message",function(e){
  var d=e.data||{};
  if(d.type==="test:send"){parent.postMessage(d.msg,"*");return}
  parent.postMessage({type:"test:got",data:d},"*");
});
parent.postMessage({type:"luran:ready"},"*");
</script>`);
  });
  chat = `http://127.0.0.1:${await listen(api)}`;
  servers.push(api);
  const host = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><body><script>window.got=[];addEventListener("message",function(e){if(e.data&&e.data.type==="test:got")got.push(e.data.data)})</script><script>${WIDGET.replace(/<\/script/gi, "<\\/script")}</script>
<script>Luran.init({tenantId:"t1",apiKey:"pk_live_test",apiBaseUrl:${JSON.stringify(chat)},chatAppUrl:${JSON.stringify(chat + "/widget")}})</script></body>`);
  });
  site = `http://localhost:${await listen(host)}`;
  servers.push(host);
});
after(async () => {
  await browser?.close();
  for (const s of servers) s.close();
});

type W = { Luran: { open(o?: unknown): void; close(): void }; got: { type?: string; prompt?: string }[] };
async function boot(): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(site + "/");
  await page.waitForFunction(() => (window as unknown as { Luran?: { isInitialized(): boolean } }).Luran?.isInitialized(), undefined, { timeout: 8000 });
  return page;
}
const prefills = (page: Page) => page.evaluate(() => (window as unknown as W).got.filter((g) => g.type === "luran:prefill"));
const open = (page: Page, o?: unknown) => page.evaluate((x) => (window as unknown as W).Luran.open(x), o);

test("open({prompt}) hands the chat app the first message once, even when opened again", CHROME, async () => {
  const page = await boot();
  await open(page, { prompt: "Do you deliver to Abuja?" });
  await page.waitForFunction(() => (window as unknown as W).got.some((g) => g.type === "luran:prefill"), undefined, { timeout: 5000 });
  assert.deepEqual(await prefills(page), [{ type: "luran:prefill", prompt: "Do you deliver to Abuja?" }]);
  await page.evaluate(() => (window as unknown as W).Luran.close());
  await open(page, { prompt: "Do you deliver to Abuja?" });
  await open(page, { prompt: "A different question" });
  await open(page);
  await page.waitForTimeout(600);
  assert.equal((await prefills(page)).length, 1, "a prompt is never delivered twice");
  await page.close();
});

test("open() without a prompt, or with something that is not text, prefills nothing", CHROME, async () => {
  const page = await boot();
  await open(page);
  await open(page, { prompt: 42 });
  await open(page, { prompt: "   " });
  await page.waitForFunction(() => (window as unknown as W).got.length >= 0 && !!document.getElementById("luran-widget-iframe"), undefined, { timeout: 5000 });
  await page.waitForTimeout(600);
  assert.deepEqual(await prefills(page), []);
  await page.close();
});

test("a visitor who already has a conversation is never given a prefilled message", CHROME, async () => {
  const page = await boot();
  await open(page); // creates the chat frame
  await page.waitForFunction(() => !!document.getElementById("luran-widget-iframe"));
  await page.evaluate(() => (document.getElementById("luran-widget-iframe") as HTMLIFrameElement).contentWindow!.postMessage({ type: "test:send", msg: { type: "luran:conversationStarted", conversationId: "c1" } }, "*"));
  await page.waitForTimeout(300);
  await open(page, { prompt: "too late" });
  await page.waitForTimeout(600);
  assert.deepEqual(await prefills(page), []);
  await page.close();
});

test("the prompt is clipped to 300 characters", CHROME, async () => {
  const page = await boot();
  await open(page, { prompt: "é".repeat(500) });
  await page.waitForFunction(() => (window as unknown as W).got.some((g) => g.type === "luran:prefill"), undefined, { timeout: 5000 });
  assert.equal(Array.from((await prefills(page))[0].prompt!).length, 300);
  await page.close();
});
