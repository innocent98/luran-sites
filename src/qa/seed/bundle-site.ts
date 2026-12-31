/**
 * A bundle site served exactly the way the renderer serves it, without Next: the SAME Response builders (`documentResponse`, `assetResponse`,
 * `dataResponse`, parts and bridge files), so the headers (the real CSP), the hashes and the markup are the renderer's own. Used by the QA
 * tests and by scripts/bundle-qa-evidence.ts. NOT part of the worker image (src/qa/seed is removed from it, deploy/qa/Dockerfile).
 *
 * Draft behaviour follows the renderer's preview rules in the way the QA worker depends on (docs/public-api.md section 6): a draft is shown only
 * for the cookie that a valid token earns, on a request that asks for `?preview=1`; every other request gets the published bundle (or a 404 when
 * nothing is published). The signature check itself is the renderer's job and is covered by its own tests; here any token equal to `draftToken` is valid.
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { PublishedBundle } from "@/bundle/serve";
import { assetResponse, dataResponse, DATA_KINDS, documentResponse } from "@/bundle/serve";
import { bridgeFileResponse, partsFileResponse } from "@/bundle/parts-serve";
import { signStartedAt } from "@/api/started-at";
import { readPartsManifest } from "@/bundle/parts-manifest";
import { validateBundle, type Bundle } from "@/bundle/schema";

export const PV_COOKIE_VALUE = "bundle-qa-draft-cookie";

export type BundleFixture = { description: string; bundle: Bundle };

/** A fixture file `{ description, bundle }` from `fixtures/bundles/valid` or `fixtures/qa/bundles`, validated against the contract. */
export function loadBundleFixture(file: string): BundleFixture {
  const raw = JSON.parse(readFileSync(path.resolve(file), "utf8")) as { description: string; bundle: unknown };
  const r = validateBundle(raw.bundle);
  if (!r.ok) throw new Error(`${file} is not a valid bundle: ${JSON.stringify(r.errors.slice(0, 3))}`);
  return { description: raw.description, bundle: r.bundle };
}

export type ServedSite = {
  /** `http://<name>.localhost:<port>` */
  origin: string;
  /** Request log: path+query, whether the cookie was present, and the status given. */
  hits: { path: string; cookie: boolean; status: number }[];
  close: () => Promise<void>;
};

export type ServeOptions = {
  /** The published version (omit for "never published": every request 404s, like the status page the renderer shows). */
  published?: Bundle;
  /** The draft the preview cookie shows. */
  draft?: Bundle;
  /** Token the exchange accepts. Required for a draft. */
  draftToken?: string;
  /** Live tenant data for the parts (`fixtures/bound/<name>.json`). Default: the store's. */
  bound?: string;
  /** Host name label used in the origin, so each served site gets its own origin. */
  name?: string;
};

function site(bundle: Bundle, name: string, bound: unknown): PublishedBundle {
  const host = `${name}.localhost`;
  return { kind: "published_bundle", siteId: `site_${name}`, versionId: `ver_${name}`, etag: "e", host, primaryHost: host, publishedAt: null, bundle, partsHash: readPartsManifest().current, bound: bound as PublishedBundle["bound"], plan: { poweredByRequired: false } };
}

async function send(res: ServerResponse, r: Response, extra: Record<string, string> = {}) {
  res.writeHead(r.status, { ...Object.fromEntries(r.headers.entries()), ...extra });
  res.end(Buffer.from(await r.arrayBuffer()));
  return r.status;
}

export async function serveBundleSite(opts: ServeOptions): Promise<ServedSite> {
  const name = opts.name ?? `qa-${Math.random().toString(36).slice(2, 8)}`;
  const host = `${name}.localhost`;
  const bound = JSON.parse(readFileSync(`fixtures/bound/${opts.bound ?? "store-fashion"}.json`, "utf8"));
  const pub = opts.published ? site(opts.published, name, bound) : null;
  const draft = opts.draft ? site(opts.draft, name, bound) : null;
  const hits: ServedSite["hits"] = [];
  const parts = { current: readPartsManifest().current };

  const server: Server = createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      console.error("bundle-site handler error:", e);
      if (!res.headersSent) res.writeHead(500);
      res.end("error");
    }
  });
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://x");
    const cookie = (req.headers.cookie ?? "").includes(`luran_pv=${PV_COOKIE_VALUE}`);
    const log = (status: number) => hits.push({ path: url.pathname + url.search, cookie, status });

    // token exchange: 303 with the cookie (a wrong token earns none and shows the published page)
    if (url.searchParams.has("pt")) {
      const ok = !!opts.draftToken && url.searchParams.get("pt") === opts.draftToken && url.searchParams.get("preview") === "1";
      res.writeHead(303, { location: `${url.pathname}?preview=1`, ...(ok ? { "set-cookie": `luran_pv=${PV_COOKIE_VALUE}; Max-Age=900; Path=/; HttpOnly; SameSite=None` } : {}) });
      res.end();
      return log(303);
    }
    const wantsDraft = cookie && url.searchParams.get("preview") === "1" && !!draft;
    const active = wantsDraft ? draft! : pub;
    const file = url.pathname.startsWith("/_luran/") ? url.pathname.slice("/_luran/".length) : null;

    const formStart = /^\/_luran\/forms\/([a-z][a-z0-9-]{0,39})\/start$/.exec(url.pathname);
    if (formStart && active) {
      // the renderer's "form shown" time, signed (src/app/f/[host]/[key]/start/route.ts); a fixed test secret here
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ startedAt: signStartedAt("qa-harness-secret", `site_${name}`, formStart[1], Math.floor(Date.now() / 1000)) }));
      return log(200);
    }
    if (file === "checkout/config" && active) {
      // the renderer answers this for a live bundle site (src/api/checkout-handlers.ts): `<luran-checkout>` and the cart buttons ask it first
      res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=60" });
      res.end(JSON.stringify({ enabled: true, checkout_url: `https://${name}--secure.localhost/_luran/checkout` }));
      return log(200);
    }
    if (file !== null) {
      if (file === "preview-bridge.js") return log(await send(res, cookie ? bridgeFileResponse() : new Response("Not found", { status: 404 })));
      const partsRes = partsFileResponse(file);
      if (partsRes) return log(await send(res, partsRes));
      const m = /^data\/([a-z]+)$/.exec(file);
      if (m && active && (DATA_KINDS as readonly string[]).includes(m[1])) return log(await send(res, dataResponse(active, m[1], url.searchParams)));
      return log(await send(res, assetResponse(pub, file, host, cookie)));
    }
    if (!active) {
      res.writeHead(404, { "content-type": "text/html" });
      res.end("<!doctype html><title>Not published</title><p>Not published</p>");
      return log(404);
    }
    return log(await send(res, documentResponse(active, url.pathname.split("/").filter(Boolean), { preview: wantsDraft, parts, host })));
  };
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://${host}:${(server.address() as AddressInfo).port}`;
  return { origin, hits, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** A copy of a bundle with every image slot bound to a Cloudinary URL (the only host the renderer will serve an image from). */
export function bindSlots(bundle: Bundle, url = "https://res.cloudinary.com/luran-test/image/upload/v1/qa-slot.png"): Bundle {
  return { ...bundle, assets: bundle.assets.map((a) => ({ ...a, source: { kind: "upload" as const, ref: url } })) };
}

/** A 1x1 PNG, served for the Cloudinary host in tests (no network). */
export const PIXEL_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/**
 * `QaOptions.prepare` for tests and evidence: answers the two external hosts a bundle page may use (Google Fonts, Cloudinary) locally, so a run needs
 * no network and gives the same result every time. Fonts become empty stylesheets/files (system fallback fonts), images a 1x1 PNG.
 */
export async function mockExternalHosts(page: import("playwright-core").Page): Promise<void> {
  await page.route(/^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com)\//, (route) =>
    route.fulfill({ status: 200, contentType: route.request().resourceType() === "stylesheet" ? "text/css" : "font/woff2", body: route.request().resourceType() === "stylesheet" ? "" : "" }),
  );
  // the map part's embed (src/parts/simple.ts): a blank document of the fixed size the embed has, so layout does not depend on Google
  await page.route(/^https:\/\/(www\.google\.com\/maps\/|maps\.googleapis\.com\/)/, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>map</title><body style=margin:0></body>" }));
  await page.route(/^https:\/\/res\.cloudinary\.com\//, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PIXEL_PNG }));
}
