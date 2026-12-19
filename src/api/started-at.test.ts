import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { signStartedAt } from "./started-at";
import { createMockApi } from "./mock-server";
import { STARTED_AT_SHAPE } from "@/blocks/lib/started";

// The API's tests (tests/site_builder/test_form_signed_started_at.py) assert the same vector: if either side changes the
// algorithm, both fail together, so the renderer and the API cannot drift apart unnoticed.
const VECTOR_KEY = "test-renderer-key-0123456789abcdef-vector";
const VECTOR_SITE = "0b6f6a1e-8a0e-4c5b-9a43-5d7f3a1c2e90";

test("the signed value matches the vector the API pins, and has the documented shape", () => {
  const v = signStartedAt(VECTOR_KEY, VECTOR_SITE, "enquiry", 1766142000);
  assert.equal(v, "1766142000.qtktMoqTr1D4lgbBTdy-Ly");
  assert.ok(STARTED_AT_SHAPE.test(v));
  assert.equal(v.length, 33, "the API's startedAt limit is 40");
});

test("it is bound to the site, the form and the moment", () => {
  const base = signStartedAt(VECTOR_KEY, VECTOR_SITE, "enquiry", 1766142000);
  assert.notEqual(base, signStartedAt(VECTOR_KEY, "another-site", "enquiry", 1766142000));
  assert.notEqual(base, signStartedAt(VECTOR_KEY, VECTOR_SITE, "booking", 1766142000));
  assert.notEqual(base.split(".")[1], signStartedAt(VECTOR_KEY, VECTOR_SITE, "enquiry", 1766142001).split(".")[1]);
  assert.notEqual(base.split(".")[1], signStartedAt(VECTOR_KEY + "x", VECTOR_SITE, "enquiry", 1766142000).split(".")[1]);
});

// --- the route, against the mock API in `enforce` mode (only a signed, fresh, old-enough time counts as a person) ---------

let api: ReturnType<typeof createMockApi>;
let START: (req: Request, ctx: { params: Promise<{ host: string; key: string }> }) => Promise<Response>;
let POST: (req: Request, ctx: { params: Promise<{ host: string; key: string }> }) => Promise<Response>;
const HOST = "glow-salon.localhost";
const KEY = "k".repeat(32);
const SITE = "site_glow-salon"; // what the mock's by-host answers as siteId

before(async () => {
  api = createMockApi({ port: 0, key: KEY, domain: "localhost", startedAt: "enforce" });
  const port = await api.listen();
  Object.assign(process.env, { SITES_SOURCE: "api", LURAN_API_BASE: `http://127.0.0.1:${port}/api/v1`, RENDERER_KEY: KEY, SITES_DOMAIN: "localhost", NODE_ENV: "production" });
  process.env.RENDERER_CLIENT_IP_HEADER = "x-real-ip";
  ({ GET: START } = await import("@/app/f/[host]/[key]/start/route"));
  ({ POST } = await import("@/app/f/[host]/[key]/route"));
});
after(() => api.server.close());

const same = { "sec-fetch-site": "same-origin" };
const start = (key = "booking", host = HOST, headers: Record<string, string> = same) =>
  START(new Request(`https://${host}/_luran/forms/${key}/start`, { headers: { host, ...headers } }), { params: Promise.resolve({ host, key }) });
const GOOD = { fields: { name: "Ada Test", phone: "08012345678", service: "Silk press", date: "2026-12-30" }, hp: "", page: "/" };
let ip = 10;
const post = (body: unknown, key = "booking") => {
  const headers = { "content-type": "application/json", ...same, origin: `https://${HOST}`, "x-real-ip": `203.0.113.${ip++}` };
  return POST(new Request(`https://${HOST}/_luran/forms/${key}`, { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({ host: HOST, key }) });
};
const stored = async () => ((await (await fetch(`http://127.0.0.1:${(api.server.address() as { port: number }).port}/__mock/entries`)).json()) as unknown[]).length;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("start: a same-origin GET gets a signed time for this site and form, never cached", async () => {
  const r = await start();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const { startedAt } = await r.json();
  assert.ok(STARTED_AT_SHAPE.test(startedAt), startedAt);
  const epoch = Number(startedAt.split(".")[0]);
  assert.ok(Math.abs(epoch - Date.now() / 1000) < 5);
  assert.equal(startedAt, signStartedAt(KEY, SITE, "booking", epoch), "signed with the renderer key for the site the host resolves to");
});

test("start: cross-site, unknown host, unpublished, bad key and a missing renderer key are refused", async () => {
  assert.equal((await start("booking", HOST, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await start("booking", HOST, {})).status, 403, "no Sec-Fetch-Site and no Origin: not trusted");
  assert.equal((await start("booking", "nobody-here.localhost")).status, 404);
  assert.equal((await start("booking", "unpublished-demo.localhost")).status, 404);
  assert.equal((await start("Bad_Key")).status, 404);
  const keep = process.env.RENDERER_KEY;
  process.env.RENDERER_KEY = "";
  try {
    const r = await start();
    assert.equal(r.status, 503);
    assert.equal(r.headers.get("retry-after"), "60");
  } finally {
    process.env.RENDERER_KEY = keep;
  }
});

test("enforce: a time from /start, held 2+ seconds, is stored; the same time sent at once, an unsigned time or a forged one is not", async () => {
  const t = (await (await start()).json()).startedAt as string;
  const n = await stored();
  const fast = await post({ ...GOOD, startedAt: t });
  assert.equal(fast.status, 202, "answers like a stored entry");
  assert.equal(await stored(), n, "shown under 2 s ago: dropped");
  await sleep(2200);
  assert.equal((await post({ ...GOOD, startedAt: t })).status, 202);
  assert.equal(await stored(), n + 1, "the same time after 2 s: stored");
  const epoch = Number(t.split(".")[0]);
  const forged = [`${epoch - 3600}.${t.split(".")[1]}`, signStartedAt("another-key".padEnd(32, "x"), SITE, "booking", epoch - 60), signStartedAt(KEY, SITE, "other", epoch - 60), "2026-01-01T00:00:00Z", ""];
  for (const f of forged) {
    const r = await post({ ...GOOD, ...(f ? { startedAt: f } : {}) });
    assert.equal(r.status, 202, `forged ${f}`);
  }
  assert.equal(await stored(), n + 1, "none of the forged or unsigned ones was stored");
});
