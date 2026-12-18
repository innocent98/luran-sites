import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_BUDGET } from "./analyze";
import { budgetVerdict, extractHrefs, runSmoke, type FetchResult, type SmokeDeps } from "./smoke";
import type { PageMetrics } from "./types";

const html = (extra = "") => `<!doctype html><html><head><title>Shop</title></head><body>${"x".repeat(600)}${extra}</body></html>`;
const ok = (body: string): FetchResult => ({ status: 200, contentType: "text/html; charset=utf-8", body, ms: 5 });
const m = (over: Partial<PageMetrics> = {}): PageMetrics => ({ cls: 0, lcpMs: 900, fcpMs: 400, requests: 30, transferBytes: 700_000, imageBytes: 100_000, jsBytes: 200_000, domNodes: 400, loadMs: 800, ...over });

const deps = (pages: Record<string, FetchResult>, extra: Partial<SmokeDeps> = {}): SmokeDeps => ({
  fetchText: async (url) => pages[new URL(url).pathname] ?? pages[url] ?? { status: 404, contentType: "text/html", body: "", ms: 1 },
  ...extra,
});

test("extractHrefs reads anchors and decodes &amp;", () => {
  assert.deepEqual(extractHrefs(`<a class="x" href="/a?x=1&amp;y=2">a</a><A HREF="tel:+2348012345678">t</A><link href="/s.css">`), ["/a?x=1&y=2", "tel:+2348012345678"]);
});

test("healthy site: pages, links, widget and budget pass; form check is honestly skipped without a backend", async () => {
  const r = await runSmoke(
    { baseUrl: "https://x.example", pagePaths: ["/", "/menu"], chat: { enabled: true, tenantId: "t1", publicKey: "pk_x", apiBase: "https://api.example" }, forms: [{ id: "enquiry", label: "Enquiry" }] },
    deps(
      { "/": ok(html('<a href="https://wa.me/2348012345678">wa</a><a href="mailto:a@b.co">m</a>')), "/menu": ok(html()), "https://api.example/api/v1/widget/public/config/t1": ok('{"enabled":true}') },
      { mobileMetrics: async () => ({ "/": m(), "/menu": m() }) },
    ),
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.skipped, ["form_submit"]);
  assert.match(r.checks.find((c) => c.id === "contact_links")!.message, /2 phone, e-mail and WhatsApp/);
});

test("a 404 page, a missing title, a thin body and a non-HTML response each fail pages_200", async () => {
  const r = await runSmoke({ baseUrl: "https://x.example", pagePaths: ["/", "/a", "/b", "/c"] }, deps({ "/": ok(html()), "/a": { status: 404, contentType: "text/html", body: "", ms: 1 }, "/b": ok("<html><body>" + "x".repeat(600)), "/c": { ...ok(html()), contentType: "application/json" } }));
  const c = r.checks.find((x) => x.id === "pages_200")!;
  assert.equal(c.status, "fail");
  assert.deepEqual((c.detail as { path: string }[]).map((d) => d.path), ["/a", "/b", "/c"]);
  assert.equal(r.ok, false);
});

test("a malformed WhatsApp or tel link fails contact_links", async () => {
  const r = await runSmoke({ baseUrl: "https://x.example", pagePaths: ["/"] }, deps({ "/": ok(html('<a href="https://wa.me/+234 801">w</a><a href="tel:call-us">t</a>')) }));
  assert.equal(r.checks.find((c) => c.id === "contact_links")!.status, "fail");
  assert.deepEqual(r.failed, ["contact_links"]);
});

test("widget: chat without tenant/key fails, 500 fails, non-JSON fails, disabled chat is skipped", async () => {
  const run = (chat: object, cfg?: FetchResult) => runSmoke({ baseUrl: "https://x.example", pagePaths: ["/"], chat: chat as never }, deps({ "/": ok(html()), "https://api.example/api/v1/widget/public/config/t1": cfg ?? ok("{}") }));
  const st = async (p: Promise<Awaited<ReturnType<typeof runSmoke>>>) => (await p).checks.find((c) => c.id === "widget_config")!.status;
  assert.equal(await st(run({ enabled: true })), "fail");
  assert.equal(await st(run({ enabled: true, tenantId: "t1", publicKey: "pk", apiBase: "https://api.example" }, { status: 500, contentType: "", body: "", ms: 1 })), "fail");
  assert.equal(await st(run({ enabled: true, tenantId: "t1", publicKey: "pk", apiBase: "https://api.example" }, ok("not json"))), "fail");
  assert.equal(await st(run({ enabled: false })), "skipped");
});

test("form submit: a rejected test entry fails; accepted passes; a crash is a failure, not an exception", async () => {
  const pages = { "/": ok(html()) };
  const forms = [{ id: "a", label: "A" }, { id: "b", label: "B" }];
  const r1 = await runSmoke({ baseUrl: "https://x.example", pagePaths: ["/"], forms }, deps(pages, { submitTestEntry: async (f) => ({ accepted: f.id === "a", detail: "spam score" }) }));
  const c1 = r1.checks.find((c) => c.id === "form_submit")!;
  assert.equal(c1.status, "fail");
  assert.deepEqual(c1.detail, [{ form: "b", detail: "spam score" }]);
  const r2 = await runSmoke({ baseUrl: "https://x.example", pagePaths: ["/"], forms }, deps(pages, { submitTestEntry: async () => ({ accepted: true }) }));
  assert.equal(r2.checks.find((c) => c.id === "form_submit")!.status, "pass");
  const r3 = await runSmoke({ baseUrl: "https://x.example", pagePaths: ["/"], forms }, deps(pages, { submitTestEntry: async () => { throw new Error("db down"); } }));
  assert.equal(r3.checks.find((c) => c.id === "form_submit")!.status, "fail");
});

test("mobile budget: over-budget bytes, requests, CLS and LCP fail; inside passes", () => {
  assert.equal(budgetVerdict({ "/": m() }, DEFAULT_BUDGET).failures.length, 0);
  const f = budgetVerdict({ "/": m({ transferBytes: 3_000_000, requests: 99, cls: 0.4, lcpMs: 9000 }) }, DEFAULT_BUDGET).failures.map((x) => x.what);
  assert.deepEqual(f, ["transferBytes", "requests", "cls", "lcpMs"]);
  assert.equal(budgetVerdict({ "/": m({ cls: 0.15 }) }, DEFAULT_BUDGET).failures.length, 0); // 0.1-0.25 is a warning in QA, not a publish blocker
});
