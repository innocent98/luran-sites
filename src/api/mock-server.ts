/**
 * A local stand-in for the Luran public API that serves docs/public-api.md EXACTLY (shapes, status codes,
 * error codes, ETag/304). The renderer talks to it with LURAN_API_BASE only; switching to the real API is
 * configuration. Not part of the production bundle (scripts/mock-api.ts and tests import it).
 *
 * Hosts: `<slug>.localhost` serves sites/<slug>.json. Scenario slugs override the state:
 *   unpublished-demo, suspended-abuse-demo, suspended-paused-demo, down-demo (500), moved-demo (primaryHost differs)
 * Control (not part of the contract): POST /__mock/state {slug, state}, POST /__mock/bump {slug}, GET /__mock/stats
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

type State = "published" | "unpublished" | "suspended_abuse" | "suspended_paused" | "down";
export type MockOptions = { port?: number; key?: string; sitesDir?: string; boundDir?: string; domain?: string };

const SCENARIOS: Record<string, State> = {
  "unpublished-demo": "unpublished",
  "suspended-abuse-demo": "suspended_abuse",
  "suspended-paused-demo": "suspended_paused",
  "down-demo": "down",
};

const emptyBound = () => ({
  offerings: [],
  reviews: { summary: null, items: [] },
  hours: null,
  contact: { whatsapp: null, phone: null, email: null, address: null, geo: null, social: [] },
  collections: [],
});

export function createMockApi(opts: MockOptions = {}): { server: Server; stats: Record<string, number>; listen: () => Promise<number> } {
  const key = opts.key ?? process.env.MOCK_RENDERER_KEY ?? "mock-renderer-key";
  const sitesDir = opts.sitesDir ?? path.join(process.cwd(), "sites");
  const boundDir = opts.boundDir ?? path.join(process.cwd(), "fixtures", "bound");
  const domain = (opts.domain ?? process.env.SITES_DOMAIN ?? "localhost").toLowerCase();
  const states = new Map<string, State>();
  const versions = new Map<string, number>();
  const stats: Record<string, number> = { byHost: 0, hosts: 0, versions: 0, entries: 0 };

  const slugOf = (host: string) => (host.endsWith(`.${domain}`) && !host.slice(0, -domain.length - 1).includes(".") ? host.slice(0, -domain.length - 1) : null);
  const readSite = (slug: string) => {
    if (!/^[a-z0-9-]{1,40}$/.test(slug)) return null;
    for (const dir of [sitesDir, path.join(path.dirname(boundDir), "mock-sites")]) {
      const f = path.join(dir, `${slug}.json`);
      if (existsSync(f)) return JSON.parse(readFileSync(f, "utf8"));
    }
    return null;
  };
  const readBound = (slug: string) => {
    const f = path.join(boundDir, `${slug}.json`);
    return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : emptyBound();
  };

  const send = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    const text = body === undefined ? "" : JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json", ...extra });
    res.end(text);
  };
  const error = (res: ServerResponse, status: number, code: string, message: string, extra: Record<string, string> = {}, details?: unknown) =>
    send(res, status, { error: { code, message, ...(details ? { details } : {}) } }, extra);

  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let n = 0;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        n += c.length;
        if (n > 16 * 1024) reject(new Error("too large"));
        chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    });

  function envelope(slug: string, host: string) {
    const site = readSite(slug);
    if (!site) return null;
    const st = states.get(slug) ?? SCENARIOS[slug] ?? "published";
    const v = versions.get(slug) ?? 1;
    const published = st === "published";
    const suspended = st === "suspended_abuse" || st === "suspended_paused";
    const bound = published ? readBound(slug) : null;
    const hash = Buffer.from(JSON.stringify(bound ?? {})).toString("base64").slice(0, 6).replace(/[^a-z0-9]/gi, "x");
    return {
      state: suspended ? "suspended" : published ? "published" : "unpublished",
      siteId: `site_${slug}`,
      versionId: `ver_${slug}_${v}`,
      etag: `"v-${slug}-${v}-${hash}"`,
      schemaVersion: 1,
      host,
      primaryHost: slug === "moved-demo" ? `www.moved-demo.example` : host,
      publishedAt: published ? "2026-12-18T10:15:00Z" : null,
      suspended,
      suspension: suspended ? { reason: st === "suspended_abuse" ? "abuse" : "owner_paused", since: "2026-12-17T08:00:00Z" } : null,
      plan: { poweredByRequired: slug.includes("free") },
      spec: published ? site : null,
      bound,
    };
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://mock");
      const p = url.pathname;
      if (p.startsWith("/__mock/")) {
        if (p === "/__mock/stats") return send(res, 200, stats);
        const b = JSON.parse((await readBody(req)) || "{}");
        if (p === "/__mock/state") states.set(b.slug, b.state);
        if (p === "/__mock/bump") versions.set(b.slug, (versions.get(b.slug) ?? 1) + 1);
        return send(res, 200, { ok: true });
      }
      if (!p.startsWith("/api/v1/public/")) return error(res, 404, "not_found", "Unknown route.");
      if (req.headers["x-renderer-key"] !== key) return error(res, 401, "unauthorized", "Missing or invalid renderer key.");
      const rest = p.slice("/api/v1/public/".length);

      if (rest === "sites/by-host" && req.method === "GET") {
        stats.byHost++;
        const host = (url.searchParams.get("host") ?? "").toLowerCase();
        if (!/^[a-z0-9.-]{1,253}$/.test(host)) return error(res, 400, "invalid_host", "The host is missing or not a valid hostname.");
        const slug = slugOf(host);
        if (slug && (states.get(slug) ?? SCENARIOS[slug]) === "down") return error(res, 500, "internal_error", "Something went wrong.");
        const body = slug ? envelope(slug, host) : null;
        if (!body) return error(res, 404, "site_not_found", "No site is mapped to this host.");
        if (req.headers["if-none-match"] === body.etag) {
          res.writeHead(304, { etag: body.etag });
          return res.end();
        }
        return send(res, 200, body, { etag: body.etag, "cache-control": "no-cache", vary: "X-Renderer-Key" });
      }

      let m = rest.match(/^sites\/([^/]+)\/hosts$/);
      if (m && req.method === "GET") {
        stats.hosts++;
        const slug = m[1].replace(/^site_/, "");
        if (!readSite(slug)) return error(res, 404, "site_not_found", "No such site.");
        const h = `${slug}.${domain}`;
        return send(res, 200, { siteId: m[1], hosts: [h], primaryHost: slug === "moved-demo" ? "www.moved-demo.example" : h });
      }

      m = rest.match(/^sites\/([^/]+)\/versions\/([^/]+)$/);
      if (m && req.method === "GET") {
        stats.versions++;
        const slug = m[1].replace(/^site_/, "");
        const site = readSite(slug);
        if (!site) return error(res, 404, "version_not_found", "No such version.");
        const host = `${slug}.${domain}`;
        const e = { ...envelope(slug, host)!, state: "draft", versionId: m[2], spec: site, bound: readBound(slug) };
        return send(res, 200, e);
      }

      m = rest.match(/^sites\/([^/]+)\/collections\/([^/]+)\/entries$/);
      if (m && req.method === "POST") {
        stats.entries++;
        const ct = req.headers["content-type"] ?? "";
        if (!ct.startsWith("application/json")) return error(res, 415, "unsupported_media_type", "Send application/json.");
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return error(res, 413, "payload_too_large", "Body too large or not JSON.");
        }
        const f = body?.fields ?? {};
        if (body?.hp) return send(res, 202, { status: "received", message: "Thanks, we got your message." });
        const fields: Record<string, string> = {};
        if (!f.name) fields.name = "required";
        if (!f.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) fields.email = f.email ? "invalid_email" : "required";
        if (Object.keys(fields).length) return error(res, 422, "validation_failed", "Please check the highlighted fields.", {}, { fields });
        return send(res, 202, { status: "received", message: "Thanks, we got your message." });
      }
      return error(res, 404, "not_found", "Unknown route.");
    } catch (e) {
      return error(res, 500, "internal_error", (e as Error).message);
    }
  });

  return { server, stats, listen: () => new Promise((r) => server.listen(opts.port ?? 4010, "127.0.0.1", () => r((server.address() as { port: number }).port))) };
}
