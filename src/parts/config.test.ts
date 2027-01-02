import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG_URL, fetchCheckoutConfig, readConfig } from "./config";

const reply = (status: number, body: unknown) => (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

const URL_OK = "https://shop--secure.sites.test/_luran/checkout";
const UNKNOWN = { enabled: true, checkoutUrl: null }; // the cart stays; "Checkout" asks again before going anywhere
const OFF = { enabled: false, checkoutUrl: null };

test("readConfig: an explicit false, or enabled with no usable secure address, turns checkout off", () => {
  assert.deepEqual(readConfig({ enabled: false }), OFF);
  assert.deepEqual(readConfig({ enabled: false, checkout_url: URL_OK }), OFF);
  assert.deepEqual(readConfig({ enabled: true, checkout_url: URL_OK }), { enabled: true, checkoutUrl: URL_OK });
  for (const url of [undefined, null, "", "https://evil.test/_luran/checkout", "http://shop--secure.sites.test/_luran/checkout", 5]) assert.deepEqual(readConfig({ enabled: true, checkout_url: url }), OFF, String(url));
  for (const unknown of [null, undefined, {}, [], "no", 0, { enabled: "false" }, { enabled: 0 }, { enabled: null }, { checkout_url: URL_OK }]) assert.deepEqual(readConfig(unknown), UNKNOWN, JSON.stringify(unknown));
});

test("readConfig: a shop with buyer sign-in also says where the account is; only a secure account address is taken", () => {
  const account = "https://shop--secure.sites.test/_luran/account";
  assert.deepEqual(readConfig({ enabled: true, checkout_url: URL_OK, account_url: account }), { enabled: true, checkoutUrl: URL_OK, accountUrl: account });
  for (const bad of [null, "", "https://evil.test/_luran/account", "http://shop--secure.sites.test/_luran/account", URL_OK, `${account}?x=1`, "javascript:alert(1)", 5])
    assert.deepEqual(readConfig({ enabled: true, checkout_url: URL_OK, account_url: bad }), { enabled: true, checkoutUrl: URL_OK }, String(bad));
  assert.deepEqual(readConfig({ enabled: false, account_url: account }), OFF);
});

test("fetchCheckoutConfig: asks the renderer's own path and reads the answer", async () => {
  let seen = "";
  const f = (async (u: string) => ((seen = u), new Response(JSON.stringify({ enabled: false })))) as unknown as typeof fetch;
  assert.deepEqual(await fetchCheckoutConfig(f), OFF);
  assert.equal(seen, CONFIG_URL);
  assert.ok(CONFIG_URL.startsWith("/_luran/"), "same origin only");
  assert.deepEqual(await fetchCheckoutConfig(reply(200, { enabled: true, checkout_url: URL_OK })), { enabled: true, checkoutUrl: URL_OK });
});

test("fetchCheckoutConfig: a missing, failing or odd answer is unknown, so the cart stays", async () => {
  assert.deepEqual(await fetchCheckoutConfig(reply(404, { error: { code: "not_found" } })), UNKNOWN);
  assert.deepEqual(await fetchCheckoutConfig(reply(503, {})), UNKNOWN);
  assert.deepEqual(await fetchCheckoutConfig(reply(200, "<html>")), UNKNOWN);
  assert.deepEqual(await fetchCheckoutConfig((async () => { throw new TypeError("offline"); }) as unknown as typeof fetch), UNKNOWN);
});
