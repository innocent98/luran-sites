// Run: npx tsx --test src/bundle/widget.test.ts
// The chat widget on a bundle page: same-origin files, a host-derived config proxy, nothing from tenant data in the CSP.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chatAppUrl, resetWidgetState, widgetApiBase, widgetConfigResponse, widgetEnabled, widgetInitResponse, widgetScriptResponse } from "./widget";

const CREDS = { tenantId: "tenant_0123456789", publicKey: "pk_live_abcdefgh12345678" };
const site = (widget: typeof CREDS | null = CREDS) => ({ widget, host: "shop.sites.test" });

let upstream: Server;
let base = "";
const calls: { url: string; key: string | undefined }[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: {} };

before(async () => {
  upstream = createServer((req, res) => {
    calls.push({ url: req.url ?? "", key: req.headers["x-api-key"] as string | undefined });
    res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.body));
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/api/v1`;
});
after(() => upstream.close());
beforeEach(() => {
  resetWidgetState();
  calls.length = 0;
  reply = { status: 200, body: { tenant_id: CREDS.tenantId, position: "bottom-left", primary_color: "#112233", greeting_message: "Hello!", secret_internal: "x", system_prompt: "do not leak", owner_email: "a@b.test" } };
});

const env = (over: Record<string, string | undefined> = {}) => ({ LURAN_WIDGET_CHAT_ORIGIN: "https://chat.example.test", LURAN_WIDGET_API_BASE: base, ...over });
const asking = (ip?: string) => new Headers(ip ? { "x-real-ip": ip } : {});
const ENV_IP = { RENDERER_CLIENT_IP_HEADER: "x-real-ip" };

test("the widget needs both credentials and the configured chat origin", () => {
  assert.equal(widgetEnabled(site(), env()), true);
  assert.equal(widgetEnabled(site(null), env()), false);
  assert.equal(widgetEnabled(site(), env({ LURAN_WIDGET_CHAT_ORIGIN: undefined })), false);
  assert.equal(widgetEnabled(site(), env({ LURAN_WIDGET_CHAT_ORIGIN: "http://chat.example.test" })), false);
});

test("the chat app URL must be on exactly the configured origin", () => {
  assert.equal(chatAppUrl(env()), "https://chat.example.test/widget");
  assert.equal(chatAppUrl(env({ LURAN_WIDGET_CHAT_APP_URL: "https://chat.example.test/w2" })), "https://chat.example.test/w2");
  assert.equal(chatAppUrl(env({ LURAN_WIDGET_CHAT_APP_URL: "https://evil.test/widget" })), null, "another origin: no widget at all");
  assert.equal(chatAppUrl(env({ LURAN_WIDGET_CHAT_APP_URL: "not a url" })), null);
});

test("the API base: https, or http outside production, never anything else", () => {
  assert.equal(widgetApiBase({}), "https://api.luranai.com/api/v1");
  assert.equal(widgetApiBase({ LURAN_WIDGET_ENV: "staging" }), "https://staging-api.luranai.com/api/v1");
  assert.equal(widgetApiBase({ LURAN_WIDGET_API_BASE: "http://127.0.0.1:1/x/" }), "http://127.0.0.1:1/x");
  assert.equal(widgetApiBase({ LURAN_WIDGET_API_BASE: "http://127.0.0.1:1/x", NODE_ENV: "production" }), null);
  assert.equal(widgetApiBase({ LURAN_WIDGET_API_BASE: "javascript:alert(1)" }), null);
});

test("widget-init.js is one init call with this site's credentials and the chat app, and 404 without a widget", async () => {
  const r = widgetInitResponse(site(), env());
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type")!, /javascript/);
  const body = await r.text();
  assert.match(body, /"tenantId":"tenant_0123456789"/);
  assert.match(body, /"apiKey":"pk_live_abcdefgh12345678"/);
  assert.match(body, /"chatAppUrl":"https:\/\/chat\.example\.test\/widget"/);
  assert.match(body, /"apiBaseUrl":"\/_luran\/widget-api"/);
  assert.ok(!/sk_|secret/i.test(body));
  assert.equal(widgetInitResponse(site(null), env()).status, 404);
  assert.equal(widgetInitResponse(site(), env({ LURAN_WIDGET_CHAT_ORIGIN: undefined })).status, 404);
});

test("widget.js is the vendored widget with the prompt patch", async () => {
  const r = widgetScriptResponse();
  assert.equal(r.status, 200);
  assert.match(await r.text(), /luran:prefill/);
  assert.equal(widgetScriptResponse("/no/such/file.js").status, 404);
});

test("config proxy: only the four public fields leave, and the key sent upstream is the stored public key", async () => {
  const r = await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.7"), { ...env(), ...ENV_IP });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { tenant_id: CREDS.tenantId, position: "bottom-left", primary_color: "#112233", greeting_message: "Hello!" });
  assert.deepEqual(calls, [{ url: `/api/v1/widget/public/config/${CREDS.tenantId}`, key: CREDS.publicKey }]);
  assert.match(r.headers.get("cache-control")!, /max-age=60/);
});

test("config proxy: the tenant is the host's, whatever the path or request headers say", async () => {
  const hdr = new Headers({ "x-api-key": "pk_live_attacker000000", "x-real-ip": "203.0.113.7" });
  assert.equal((await widgetConfigResponse(site(), "tenant_other00000", hdr, { ...env(), ...ENV_IP })).status, 404);
  assert.equal((await widgetConfigResponse(site(), "../../admin", hdr, { ...env(), ...ENV_IP })).status, 404);
  assert.equal((await widgetConfigResponse(site(null), CREDS.tenantId, hdr, { ...env(), ...ENV_IP })).status, 404);
  assert.equal(calls.length, 0, "nothing was forwarded");
  await widgetConfigResponse(site(), CREDS.tenantId, hdr, { ...env(), ...ENV_IP });
  assert.equal(calls[0].key, CREDS.publicKey, "the client's key header is never forwarded");
});

test("config proxy: odd values are replaced, an upstream failure is a plain 502 that leaks nothing", async () => {
  reply = { status: 200, body: { tenant_id: CREDS.tenantId, position: "javascript:x", primary_color: "red;background:url(//evil)", greeting_message: 7 } };
  const ok = await (await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.8"), { ...env(), ...ENV_IP })).json();
  assert.deepEqual(ok, { tenant_id: CREDS.tenantId, position: "bottom-right", primary_color: "#2563eb", greeting_message: null });
  resetWidgetState();
  reply = { status: 500, body: { detail: "stack trace with secrets" } };
  const bad = await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.8"), { ...env(), ...ENV_IP });
  assert.equal(bad.status, 502);
  assert.ok(!(await bad.text()).includes("secrets"));
  resetWidgetState();
  reply = { status: 200, body: { nothing: "useful" } };
  assert.equal((await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.8"), { ...env(), ...ENV_IP })).status, 502);
});

test("config proxy: rate limited per client address and host", async () => {
  const e = { ...env(), ...ENV_IP };
  let last = 200;
  for (let i = 0; i < 31; i++) last = (await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.9"), e)).status;
  assert.equal(last, 429);
  const r = await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.9"), e);
  assert.equal(r.headers.get("retry-after"), "60");
  assert.equal((await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.10"), e)).status, 200, "another visitor is not affected");
  assert.ok(calls.length <= 1, "answers came from the 60 s cache, not one upstream call each");
});

test("config proxy: a client address that cannot be determined fails closed (503), never one shared bucket", async () => {
  const prod = { ...env(), NODE_ENV: "production" }; // no RENDERER_CLIENT_IP_HEADER named
  assert.equal((await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.7"), prod)).status, 503);
  const named = { ...env(), RENDERER_CLIENT_IP_HEADER: "x-real-ip" };
  assert.equal((await widgetConfigResponse(site(), CREDS.tenantId, asking(), named)).status, 503, "header missing");
  assert.equal((await widgetConfigResponse(site(), CREDS.tenantId, asking("not-an-ip"), named)).status, 503, "not a single address");
  assert.equal((await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.7, 10.0.0.1"), named)).status, 503, "a list is not an address");
  assert.equal(calls.length, 0, "nothing reached the upstream");
  assert.equal((await widgetConfigResponse(site(), CREDS.tenantId, asking("203.0.113.7"), named)).status, 200);
});
