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

// ---------------------------------------------------------------- bundle payload (plan S2 T2)
import { readFileSync } from "node:fs";

const corpus = (name: string) => JSON.parse(readFileSync(`fixtures/bundles/valid/${name}.json`, "utf8")).bundle;
const envelope = (over: Record<string, unknown>) => ({
  state: "published", siteId: "s1", versionId: "v1", etag: '"e"', schemaVersion: 1, host: "a.example", primaryHost: "a.example", publishedAt: "2026-12-20T10:00:00Z",
  suspended: false, suspension: null, plan: { poweredByRequired: false }, spec: null,
  bound: { offerings: [], reviews: { summary: null, items: [] }, hours: null, contact: { whatsapp: null, phone: null, email: null, address: null, geo: null, social: [] }, collections: [] },
  ...over,
});

test("a published version with a bundle resolves to published_bundle, with its pinned parts hash", () => {
  const r = interpretByHost(envelope({ bundle: corpus("restaurant"), partsHash: "0123456789ab" }));
  assert.equal(r.kind, "published_bundle");
  if (r.kind !== "published_bundle") return;
  assert.equal(r.partsHash, "0123456789ab");
  assert.equal(r.bundle.pages[0].path, "/");
  assert.equal(r.bundle.meta.lang, "en");
});

test("parts_hash (snake case) is accepted too, and absence means unpinned", () => {
  const a = interpretByHost(envelope({ bundle: corpus("law-firm"), parts_hash: "abcdefabcdef" }));
  assert.equal(a.kind === "published_bundle" && a.partsHash, "abcdefabcdef");
  const b = interpretByHost(envelope({ bundle: corpus("law-firm") }));
  assert.equal(b.kind === "published_bundle" && b.partsHash, null);
});

test("photoCredits pass through to the bundle result, absent means none, and an old API without the field still works", () => {
  const credit = { provider: "unsplash", photographer: "Ada Lens", photographerUrl: "https://unsplash.com/@ada", pageUrl: "https://unsplash.com/photos/u1", slots: ["hero-image"] };
  const a = interpretByHost(envelope({ bundle: corpus("law-firm"), photoCredits: [credit] }));
  assert.deepEqual(a.kind === "published_bundle" && a.photoCredits, [credit]);
  const b = interpretByHost(envelope({ bundle: corpus("law-firm") }));
  assert.deepEqual(b.kind === "published_bundle" && b.photoCredits, []);
});

test("a malformed parts hash is refused, never passed into a URL", () => {
  for (const bad of ["../../etc/passwd", "ABCDEF012345", "short", "0123456789abc", "0123456789a/"]) {
    assert.throws(() => interpretByHost(envelope({ bundle: corpus("law-firm"), partsHash: bad })), UpstreamError, bad);
  }
});

test("a bundle that fails the contract is invalid_spec with its error codes", () => {
  const b = corpus("law-firm");
  b.pages[0].path = "/Admin";
  const r = interpretByHost(envelope({ bundle: b }));
  assert.equal(r.kind, "invalid_spec");
  assert.ok(r.kind === "invalid_spec" && r.codes.includes("pattern"));
});

test("a spec-only version still resolves to published (the old path coexists)", () => {
  const spec = JSON.parse(readFileSync("fixtures/contract/valid/" + readdirSyncFirst("fixtures/contract/valid"), "utf8")).spec;
  const r = interpretByHost(envelope({ spec }));
  assert.equal(r.kind, "published");
});

test("both spec and bundle present: the bundle wins; neither: upstream error", () => {
  const spec = JSON.parse(readFileSync("fixtures/contract/valid/" + readdirSyncFirst("fixtures/contract/valid"), "utf8")).spec;
  assert.equal(interpretByHost(envelope({ spec, bundle: corpus("restaurant") })).kind, "published_bundle");
  assert.throws(() => interpretByHost(envelope({})), UpstreamError);
});

function readdirSyncFirst(dir: string) {
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort()[0];
}
import { readdirSync } from "node:fs";

test("widget credentials on a bundle version are read; absent or null means no widget; anything odd is refused", () => {
  const w = { tenantId: "tenant_0123456789", publicKey: "pk_live_abcdefgh12345678" };
  const a = interpretByHost(envelope({ bundle: corpus("law-firm"), widget: w }));
  assert.deepEqual(a.kind === "published_bundle" && a.widget, w);
  for (const none of [undefined, null]) {
    const b = interpretByHost(envelope({ bundle: corpus("law-firm"), widget: none }));
    assert.equal(b.kind === "published_bundle" && b.widget, null);
  }
  for (const bad of [{ ...w, publicKey: "sk_live_abcdefgh12345678" }, { ...w, tenantId: "../x" }, { ...w, extra: 1 }, { tenantId: w.tenantId }]) {
    assert.throws(() => interpretByHost(envelope({ bundle: corpus("law-firm"), widget: bad })), UpstreamError, JSON.stringify(bad));
  }
});
