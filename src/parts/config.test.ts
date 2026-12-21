import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG_URL, fetchCheckoutConfig, readConfig } from "./config";

const reply = (status: number, body: unknown) => (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;

test("readConfig: only an explicit false turns checkout off", () => {
  assert.deepEqual(readConfig({ enabled: false }), { enabled: false });
  assert.deepEqual(readConfig({ enabled: true }), { enabled: true });
  for (const unknown of [null, undefined, {}, [], "no", 0, { enabled: "false" }, { enabled: 0 }, { enabled: null }]) assert.deepEqual(readConfig(unknown), { enabled: true }, JSON.stringify(unknown));
});

test("fetchCheckoutConfig: asks the renderer's own path and reads the flag", async () => {
  let seen = "";
  const f = (async (u: string) => ((seen = u), new Response(JSON.stringify({ enabled: false })))) as unknown as typeof fetch;
  assert.deepEqual(await fetchCheckoutConfig(f), { enabled: false });
  assert.equal(seen, CONFIG_URL);
  assert.ok(CONFIG_URL.startsWith("/_luran/"), "same origin only");
  assert.deepEqual(await fetchCheckoutConfig(reply(200, { enabled: true })), { enabled: true });
});

test("fetchCheckoutConfig: a missing, failing or odd answer is unknown, so the cart stays", async () => {
  assert.deepEqual(await fetchCheckoutConfig(reply(404, { error: { code: "not_found" } })), { enabled: true });
  assert.deepEqual(await fetchCheckoutConfig(reply(503, {})), { enabled: true });
  assert.deepEqual(await fetchCheckoutConfig(reply(200, "<html>")), { enabled: true });
  assert.deepEqual(await fetchCheckoutConfig((async () => { throw new TypeError("offline"); }) as unknown as typeof fetch), { enabled: true });
});
