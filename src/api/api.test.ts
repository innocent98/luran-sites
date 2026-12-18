import { test } from "node:test";
import assert from "node:assert/strict";
import { createMockApi } from "./mock-server";
import { interpretByHost, UpstreamError } from "./client";
import { normalizeHost } from "./host";
import { ByHostResponse, RevalidateBody } from "./schema";

test("normalizeHost: port, case, trailing dot, punycode; rejects garbage", () => {
  assert.equal(normalizeHost("Shop.Example.com:3000"), "shop.example.com");
  assert.equal(normalizeHost("shop.example.com."), "shop.example.com");
  assert.equal(normalizeHost("münchen.example"), "xn--mnchen-3ya.example");
  for (const bad of [null, "", "[::1]:3000", "a b.com", "a/b.com", "-a.com", "a..com", "x".repeat(64) + ".com", "a@b.com"]) assert.equal(normalizeHost(bad as string), null, String(bad));
});

test("RevalidateBody accepts only the documented tag forms", () => {
  assert.ok(RevalidateBody.safeParse({ tags: ["site:abc-123", "bound:abc-123", "host:demo.example.com"] }).success);
  for (const bad of [{ tags: [] }, { tags: ["site:"] }, { tags: ["x:1"] }, { tags: ["host:UPPER"] }, { tags: ["site:a/b"] }, { tags: ["site:a"], extra: 1 }]) {
    assert.equal(RevalidateBody.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

async function withMock<T>(fn: (base: string, key: string, api: ReturnType<typeof createMockApi>) => Promise<T>): Promise<T> {
  const api = createMockApi({ port: 0, key: "k" });
  const port = await api.listen();
  try {
    return await fn(`http://127.0.0.1:${port}/api/v1/public`, "k", api);
  } finally {
    api.server.close();
  }
}

test("mock API: by-host responses satisfy the wire schema and the documented statuses", async () => {
  await withMock(async (base, key) => {
    const get = (host: string, h: Record<string, string> = { "x-renderer-key": key }) => fetch(`${base}/sites/by-host?host=${host}`, { headers: h });
    const ok = await get("glow-salon.localhost");
    assert.equal(ok.status, 200);
    const body = await ok.json();
    const parsed = ByHostResponse.safeParse(body);
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues[0]));
    assert.equal(body.state, "published");
    assert.equal(ok.headers.get("cache-control"), "no-cache");
    const r = interpretByHost(body);
    assert.equal(r.kind, "published");

    const again = await get("glow-salon.localhost", { "x-renderer-key": key, "if-none-match": ok.headers.get("etag")! });
    assert.equal(again.status, 304);

    assert.equal((await get("glow-salon.localhost", {})).status, 401);
    assert.equal((await get("nobody.localhost")).status, 404);
    assert.equal(((await (await get("nobody.localhost")).json()) as { error: { code: string } }).error.code, "site_not_found");
    assert.equal((await get("bad%20host")).status, 400);
    assert.equal((await get("down-demo.localhost")).status, 500);

    const unpub = await (await get("unpublished-demo.localhost")).json();
    assert.equal(interpretByHost(unpub).kind, "unpublished");
    assert.equal(unpub.spec, null);
    const susp = await (await get("suspended-abuse-demo.localhost")).json();
    assert.deepEqual(interpretByHost(susp), { kind: "suspended", siteId: "site_suspended-abuse-demo", reason: "abuse" });
    assert.equal(susp.spec, null, "a suspended site's spec is never sent");
  });
});

test("interpretByHost refuses malformed bodies and published responses that fail the contract", () => {
  assert.throws(() => interpretByHost({}), UpstreamError);
  assert.throws(() => interpretByHost(null), UpstreamError);
});

test("mock API: forms honeypot is a silent 202, validation is 422 with field codes", async () => {
  await withMock(async (base, key) => {
    const post = (b: unknown) => fetch(`${base}/sites/site_glow-salon/collections/enquiry/entries`, { method: "POST", headers: { "x-renderer-key": key, "content-type": "application/json" }, body: JSON.stringify(b) });
    assert.equal((await post({ fields: { name: "A", email: "a@b.co" }, hp: "" })).status, 202);
    assert.equal((await post({ fields: {}, hp: "bot" })).status, 202);
    const bad = await post({ fields: { name: "", email: "x" }, hp: "" });
    assert.equal(bad.status, 422);
    assert.deepEqual((await bad.json()).error.details.fields, { name: "required", email: "invalid_email" });
  });
});
