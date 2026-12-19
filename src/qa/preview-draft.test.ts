import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { findChromium, launchBrowser } from "./browser";
import { NetPolicy, type publicOnlyLookup } from "./net-policy";
import { exchangePreview, PreviewError, QA_HEADER, redactSecrets, withPreviewFlag } from "./preview-session";
import { runQa } from "./runner";
import { safeFetch } from "./safe-fetch";
import { DEFAULT_VIEWPORTS } from "./types";
import type { Browser } from "playwright-core";

/**
 * A stand-in for the renderer that follows the renderer's preview rules (docs/public-api.md section 6): a draft is shown
 * only for the cookie that a valid token earns, and only when the request is an iframe load, carries no
 * `Sec-Fetch-Dest`, or carries the QA worker's secret. Chromium's own top-level loads say `document`.
 */
const SECRET = "qa-test-secret-" + "a".repeat(24);
const b64 = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
const TOKEN = [b64({ alg: "EdDSA", typ: "luran-preview" }), b64({ sub: "site_test", ver: "ver_1" }), b64("not-a-real-signature")].join("."); // shaped like the real one, signs nothing
const COOKIE = "ck-draft-1";

type Seen = { path: string; dest?: string; qa: boolean; cookie: boolean; accept?: string };
let renderer: http.Server;
let origin = "";
let seen: Seen[] = [];
let exchanges = 0;
let serveDraft = true;
let browser: Browser | undefined;
// CI has no Chromium installed: the tests that drive a real browser are skipped there (they run locally and in the live check).
const CHROME = { skip: findChromium() ? false : "no Chromium available" };

const page = (title: string, draft: boolean, links: string[]) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><div ${draft ? 'data-preview="1"' : ""}><main><h1>${title}</h1><p>Hello</p>${links.map((l) => `<a href="${l}">link</a>`).join(" ")}</div></main></body></html>`;

before(async () => {
  renderer = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    const dest = req.headers["sec-fetch-dest"] as string | undefined;
    const qa = req.headers[QA_HEADER] === SECRET;
    const cookie = (req.headers.cookie ?? "").includes(`luran_pv=${COOKIE}`);
    seen.push({ path: u.pathname + u.search, dest, qa, cookie, accept: req.headers.accept });
    const contextOk = dest === undefined || dest === "iframe" || qa;
    if (u.searchParams.has("pt")) {
      const headers: Record<string, string | string[]> = { location: `${u.pathname}?preview=1` };
      if (u.searchParams.get("preview") === "1" && contextOk && u.searchParams.get("pt") === TOKEN) {
        exchanges++;
        headers["set-cookie"] = `luran_pv=${COOKIE}; Max-Age=900; Path=/; HttpOnly; Secure; SameSite=None; Partitioned`;
      }
      res.writeHead(303, headers);
      return res.end();
    }
    const draft = serveDraft && u.searchParams.get("preview") === "1" && contextOk && cookie;
    res.setHeader("content-type", "text/html");
    if (u.pathname === "/") return res.end(page(draft ? "Draft home" : "Published home", !!draft, draft ? ["/about?preview=1", "/only-in-draft?preview=1"] : ["/about"]));
    if (u.pathname === "/about") return res.end(page("About", !!draft, draft ? ["/?preview=1"] : ["/"]));
    if (u.pathname === "/only-in-draft" && draft) return res.end(page("A page that exists only in the draft", true, ["/?preview=1"]));
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((r) => renderer.listen(0, "127.0.0.1", r));
  origin = `http://qa-draft.localhost:${(renderer.address() as AddressInfo).port}`;
  if (!CHROME.skip) browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  renderer.close();
});

const reset = () => {
  seen = [];
  exchanges = 0;
  serveDraft = true;
};
const opts = { skipAxe: true, skipPixelContrast: true, viewports: DEFAULT_VIEWPORTS.slice(0, 2), maxPages: 4 } as const;

test("the worker checks the DRAFT: every crawled page keeps preview rendering, internal links are probed as the draft, the token is exchanged once", CHROME, async () => {
  reset();
  const report = await runQa({ ...opts, baseUrl: origin, browser, preview: { token: TOKEN, secret: SECRET } });
  const slugs = report.viewports[0].pages.map((p) => p.slug).sort();
  assert.deepEqual(slugs, ["", "about", "only-in-draft"], "the page that exists only in the draft was crawled");
  assert.ok(!report.findings.some((f) => f.code === "QA_PAGE_LOAD_FAILED"), "no page failed to load");
  assert.ok(!report.findings.some((f) => f.code === "QA_LINK_BROKEN"), "a link to a draft-only page is not broken (it is probed as the draft)");
  assert.equal(exchanges, 1, "one exchange for the whole job, not one per viewport (PREVIEW_SINGLE_USE would refuse a second)");

  const documents = seen.filter((r) => r.dest === "document");
  assert.ok(documents.length >= 6, `Chromium loaded ${documents.length} documents`);
  for (const d of documents) {
    assert.ok(d.qa, `a top-level load carries the worker's secret: ${d.path}`);
    assert.ok(d.cookie, `a top-level load carries the preview cookie: ${d.path}`);
    assert.match(d.path, /preview=1/, `every page is requested with the preview flag: ${d.path}`);
  }
  assert.ok(seen.filter((r) => r.dest !== undefined && r.dest !== "document").every((r) => !r.qa), "sub-resource requests do not carry the secret: only page loads that need it");
  const exchange = seen.filter((r) => r.path.includes("pt="));
  assert.equal(exchange.length, 1);
  assert.equal(exchange[0].dest, undefined, "the exchange is made by Node, not by Chromium: no Sec-Fetch-Dest");
  assert.ok(exchange[0].qa);
  assert.ok(seen.filter((r) => r.dest !== undefined).every((r) => !r.path.includes("pt=")), "Chromium never saw the token");
  // the link probes (Node) used the cookie and the secret too
  const probes = seen.filter((r) => r.dest === undefined && r.path.startsWith("/only-in-draft"));
  assert.ok(probes.length >= 1 && probes.every((r) => r.qa && r.cookie && /preview=1/.test(r.path)), "probes of draft links carry the draft credentials");

  // nothing token-shaped comes back
  const text = JSON.stringify(report);
  assert.ok(!text.includes(TOKEN) && !text.includes("pt="), "no token in the report");
  assert.equal(report.target, `${origin}/`);
  assert.ok(report.notVerified.some((n) => /preview mode/.test(n)));
});

test("a draft the renderer will not show fails the job as PreviewError, never as a verdict on the published page", CHROME, async () => {
  reset();
  serveDraft = false; // the renderer answers the published page whatever the cookie says
  await assert.rejects(runQa({ ...opts, baseUrl: origin, browser, preview: { token: TOKEN, secret: SECRET } }), (e: unknown) => e instanceof PreviewError && /did not show the draft/.test((e as Error).message));
});

test("without the worker's secret the renderer refuses the exchange (top-level load), and the error leaks nothing", CHROME, async () => {
  reset();
  const noSecret = { token: TOKEN };
  // Node sends no Sec-Fetch-Dest, so the exchange itself passes; it is the later document loads that need the secret
  const cookie = await exchangePreview(new URL(origin), noSecret);
  assert.equal(cookie.value, COOKIE);
  await assert.rejects(runQa({ ...opts, baseUrl: origin, browser, preview: noSecret }), (e: unknown) => e instanceof PreviewError && /did not show the draft/.test((e as Error).message));
  reset();
  await assert.rejects(exchangePreview(new URL(origin), { token: "not-the-token", secret: SECRET }), (e: unknown) => {
    const m = (e as Error).message;
    return e instanceof PreviewError && /did not accept/.test(m) && !m.includes("not-the-token") && !m.includes(SECRET);
  });
});

test("a preview token is never sent in clear to anything but a development *.localhost origin", async () => {
  await assert.rejects(exchangePreview(new URL("http://sites.example.com/"), { token: TOKEN, secret: SECRET }), /must be https/);
});

test("the secret and the cookie are never replayed to another host by the Node-side fetch", async () => {
  let got: http.IncomingHttpHeaders = {};
  const other = http.createServer((req, res) => {
    got = req.headers;
    res.end("ok");
  });
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
  const o = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  const loopback = ((_h: string, op: unknown, cb: (...x: unknown[]) => void) => {
    const done = typeof op === "function" ? (op as (...x: unknown[]) => void) : cb;
    return (op as { all?: boolean })?.all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4);
  }) as unknown as typeof publicOnlyLookup;
  const res = await safeFetch(`${o}/img.png`, { policy: new NetPolicy([o]), lookup: loopback, headers: { [QA_HEADER]: SECRET, cookie: `luran_pv=${COOKIE}`, accept: "image/*" } });
  other.close();
  assert.ok(res.ok);
  assert.equal(got[QA_HEADER], undefined);
  assert.equal(got.cookie, undefined);
  assert.equal(got.accept, "image/*");
});

test("redactSecrets removes a pt parameter and anything shaped like a token", () => {
  assert.equal(redactSecrets(`GET https://a.example/?preview=1&pt=${TOKEN}&x=1`), "GET https://a.example/?preview=1&pt=[redacted]&x=1");
  assert.equal(redactSecrets(`bearer ${TOKEN} sent`), "bearer [redacted-token] sent");
  assert.equal(redactSecrets("nothing here"), "nothing here");
});

test("withPreviewFlag keeps the path, adds preview=1 once and never a token", () => {
  assert.equal(withPreviewFlag("https://a.example/about"), "https://a.example/about?preview=1");
  assert.equal(withPreviewFlag("https://a.example/about?preview=1&x=2"), "https://a.example/about?preview=1&x=2");
});
