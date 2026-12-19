/**
 * Live check of "the QA worker checks the DRAFT" against a RUNNING renderer (docs/qa/service.md, "Checking a draft").
 *   renderer: built from the preview-hardening branch, started with PREVIEW_PUBLIC_KEY, PREVIEW_SINGLE_USE=1 and
 *             QA_RENDER_SECRET, serving the mock API (scripts/mock-api.ts), on RENDERER_PORT (default 3120)
 *   QA_RENDER_SECRET=<same secret> PREVIEW_PRIVATE_KEY=<ed25519 pem, \n escaped> npx tsx scripts/qa-draft-live.ts
 * Starts the worker's HTTP server in this process, then POSTs /qa the way the backend does. Prints one line per case.
 */
import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startServer } from "../src/qa/server";

const PORT = Number(process.env.RENDERER_PORT ?? 3120);
const SECRET = process.env.QA_RENDER_SECRET ?? "";
const PRIV = process.env.PREVIEW_PRIVATE_KEY?.replace(/\\n/g, "\n");
if (!PRIV || !SECRET) throw new Error("set PREVIEW_PRIVATE_KEY and QA_RENDER_SECRET");

function mint(slug: string, over: Record<string, unknown> = {}) {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: "EdDSA", typ: "luran-preview" });
  const c = enc({ iss: "luran-api", aud: "luran-renderer-preview", sub: `site_${slug}`, ver: `ver_${slug}_1`, iat: now - 5, exp: now + 600, jti: randomUUID(), ...over });
  return `${h}.${c}.${sign(null, Buffer.from(`${h}.${c}`), createPrivateKey(PRIV!)).toString("base64url")}`;
}

type Json = { target?: string; blocked?: boolean; error?: string; reason?: string; summary?: { errors: number }; notVerified?: string[]; viewports?: { pages: { slug: string }[] }[] };
let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
};

async function run(renderSecret: string | undefined, renderUrl: string) {
  const { server, close } = startServer({ port: 0, host: "127.0.0.1", allowSpec: false, allowedLocalPorts: [PORT], concurrency: 1, jobTimeoutMs: 90_000, maxQueue: 5, recycleAfterJobs: 50, outDir: mkdtempSync(path.join(tmpdir(), "qa-live-")), allowedHostSuffixes: [".localhost"], renderPort: PORT, renderSecret });
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/qa`, { method: "POST", body: JSON.stringify({ renderUrl, viewports: [360, 768], maxPages: 3 }) });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) as Json };
  } finally {
    await close();
  }
}

async function main() {
  const glow = mint("glow-salon");
  const a = await run(SECRET, `http://glow-salon.localhost:${PORT}/?preview=1&pt=${glow}`);
  const pages = (a.json.viewports?.[0]?.pages ?? []).map((p) => p.slug || "(home)");
  check("published site, draft URL, worker has the secret: 200 with a report of the draft", a.status === 200 && pages.length >= 1, `pages ${pages.join(", ")}; errors ${a.json.summary?.errors}, blocked ${a.json.blocked}`);
  check("the report names the origin only and contains no token", a.json.target === `http://glow-salon.localhost:${PORT}/` && !a.text.includes(glow) && !/pt=/.test(a.text));
  check("the report says it was the editor's preview mode", (a.json.notVerified ?? []).some((n: string) => /preview mode/.test(n)));

  const fresh = mint("unpublished-demo");
  const b = await run(SECRET, `http://unpublished-demo.localhost:${PORT}/?preview=1&pt=${fresh}`);
  check("an UNPUBLISHED site (first publish): the draft is checked, not the status page", b.status === 200 && (b.json.viewports?.[0]?.pages ?? []).length >= 1, `status ${b.status}; errors ${b.json.summary?.errors}`);

  // The worker now fetches the render origin in Node: no Sec-Fetch-Dest, which the renderer's iframe rule treats as a non-browser client.
  // So the secret is a safety net, not a requirement (docs/qa/service.md, "One consequence worth knowing").
  const c = await run(undefined, `http://glow-salon.localhost:${PORT}/?preview=1&pt=${mint("glow-salon")}`);
  check("worker WITHOUT the secret: the draft is still shown (Node requests carry no Sec-Fetch-Dest)", c.status === 200 && (c.json.viewports?.[0]?.pages ?? []).length >= 1, `status ${c.status}`);
  const t = mint("glow-salon");
  const d = await run(SECRET, `http://glow-salon.localhost:${PORT}/?preview=1&pt=${t.slice(0, -4)}AAAA`);
  check("a tampered token: 502 preview_unavailable, nothing about the token in the answer", d.status === 502 && !d.text.includes(t.slice(0, 40)), d.json.reason ?? "");
  const e = await run(SECRET, `http://glow-salon.localhost:${PORT}/?preview=1&pt=${mint("someone-else", { sub: "site_someone-else" })}`);
  check("another site's token: 502 preview_unavailable", e.status === 502, e.json.reason ?? "");
  const f = await run(SECRET, `http://glow-salon.localhost:${PORT}/`);
  check("no preview at all (a published-site check): still works, 200", f.status === 200);
  // A published site whose primary host is another name (the mock's `moved-demo`): the renderer answers a normal visit with a 308 to
  // <scheme>://www.moved-demo.example/ (http here: the local renderer is http). The worker must not follow it (Chromium never connects there), and says where it points.
  const g = await run(SECRET, `http://moved-demo.localhost:${PORT}/`);
  const gMsg = JSON.stringify(g.json);
  check("a plain check of a site with a primary host: the redirect is NOT followed, the finding names the origin", g.status === 200 && /redirects to https?:\/\/www\.moved-demo\.example/.test(gMsg), `status ${g.status}; ${(gMsg.match(/redirects to [^;]*/) ?? [""])[0]}`);
  // The same site's DRAFT: the renderer serves a preview request in place, never redirects it.
  const h = await run(SECRET, `http://moved-demo.localhost:${PORT}/?preview=1&pt=${mint("moved-demo")}`);
  check("the draft of a site with a primary host is served in place and checked (no redirect)", h.status === 200 && (h.json.viewports?.[0]?.pages ?? []).length >= 1 && !/redirects to/.test(JSON.stringify(h.json)), `status ${h.status}`);
  process.exit(failed ? 1 : 0);
}
main();
