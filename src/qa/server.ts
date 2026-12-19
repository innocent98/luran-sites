/**
 * QA worker HTTP surface (the backend's arq job calls this):
 *   POST /qa      { renderUrl | spec, viewports?: number[], checkExternalLinks?, maxPages? }  -> QaReport
 *   GET  /qa/<id>/<file>.png   saved screenshots
 *   GET  /healthz
 * One shared Chromium, a FIFO queue with concurrency QA_CONCURRENCY (default 1), a per-job timeout, a bearer token,
 * and a host allow-list so the worker cannot be pointed at arbitrary internal URLs (SSRF).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Browser } from "playwright-core";
import { launchBrowser } from "./browser";
import { PreviewError, redactSecrets } from "./preview-session";
import { tempSite } from "./render-target";
import { runQa } from "./runner";
import { DEFAULT_VIEWPORTS } from "./types";

const Body = z
  .object({
    renderUrl: z.string().url().optional(),
    spec: z.record(z.string(), z.unknown()).optional(),
    viewports: z.array(z.number().int().min(280).max(2560)).max(4).optional(),
    checkExternalLinks: z.boolean().optional(),
    maxPages: z.number().int().min(1).max(12).optional(),
  })
  .refine((b) => !!b.renderUrl !== !!b.spec, "give exactly one of renderUrl or spec");

export type ServerConfig = { port: number; /** listen address; 127.0.0.1 unless the service runs in a container (then 0.0.0.0, and a token is mandatory) */ host: string; /** accept `spec` bodies (needs a renderer on the same machine sharing `sites/`); off in the container image */ allowSpec: boolean; /** Ports a `*.localhost` render URL may use (the renderer's). */ allowedLocalPorts: number[]; token?: string; concurrency: number; jobTimeoutMs: number; /** reject with 429 once this many jobs are waiting */ maxQueue: number; /** close and relaunch Chromium after this many jobs (bounds slow memory growth) */ recycleAfterJobs: number; outDir: string; allowedHostSuffixes: string[]; renderPort: number; /** the renderer's `QA_RENDER_SECRET` (sent as `X-Luran-Qa` to the render origin only); with several, the first is used */ renderSecret?: string };

export function configFromEnv(): ServerConfig {
  return {
    port: Number(process.env.QA_PORT ?? 3120),
    host: process.env.QA_HOST ?? "127.0.0.1",
    allowSpec: process.env.QA_ALLOW_SPEC !== "0",
    allowedLocalPorts: (process.env.QA_ALLOWED_LOCAL_PORTS ?? process.env.QA_RENDER_PORT ?? "3110").split(",").map(Number),
    token: process.env.QA_TOKEN,
    concurrency: Number(process.env.QA_CONCURRENCY ?? 1),
    jobTimeoutMs: Number(process.env.QA_JOB_TIMEOUT_MS ?? 120_000),
    maxQueue: Number(process.env.QA_MAX_QUEUE ?? 10),
    recycleAfterJobs: Number(process.env.QA_RECYCLE_AFTER_JOBS ?? 50),
    outDir: path.resolve(process.env.QA_OUT_DIR ?? "qa-out/server"),
    allowedHostSuffixes: (process.env.QA_ALLOWED_HOSTS ?? ".localhost").split(",").map((s) => s.trim()).filter(Boolean),
    renderPort: Number(process.env.QA_RENDER_PORT ?? 3110),
    renderSecret: process.env.QA_RENDER_SECRET?.split(",").map((s) => s.trim()).find(Boolean),
  };
}

export function hostAllowed(url: string, suffixes: string[], localPorts?: number[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  // https only: a preview token and the QA secret travel in this request's URL and headers. The one exception is a
  // development `*.localhost` render URL, which never leaves the machine (and is port-pinned below).
  const loopback = u.hostname === "localhost" || u.hostname.endsWith(".localhost");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) return false;
  if (u.username || u.password) return false;
  // a loopback render URL may only target the renderer's own port, never another local service
  if (localPorts && (u.hostname === "localhost" || u.hostname.endsWith(".localhost")) && !localPorts.includes(Number(u.port || (u.protocol === "https:" ? 443 : 80)))) return false;
  return suffixes.some((s) => (s.startsWith(".") ? u.hostname.endsWith(s) : u.hostname === s));
}

/** `QA_TOKEN` may hold two secrets, comma separated, so the backend and the worker can be rotated one after the other. */
export function tokenOk(header: string | undefined, token: string): boolean {
  const given = createHash("sha256").update((header ?? "").replace(/^Bearer /i, "")).digest();
  let ok = false;
  // every configured secret is compared, none exits early; hashing first makes the length irrelevant to the timing
  for (const t of token.split(",").map((x) => x.trim()).filter(Boolean)) ok = timingSafeEqual(given, createHash("sha256").update(t).digest()) || ok;
  return ok;
}

/**
 * The render URL the backend sends is `https://<slug>.<sites>/?preview=1&pt=<token>`. Split it into the origin to test
 * and the token, which is kept apart from every URL from here on. `preview=1` without a token is refused (it would
 * silently check the published site when the caller meant the draft).
 */
export function splitRenderUrl(raw: string): { origin: string; token?: string } | { error: string } {
  const u = new URL(raw);
  const tokens = u.searchParams.getAll("pt");
  if (tokens.length > 1) return { error: "renderUrl carries more than one pt" };
  const token = tokens[0] || undefined;
  if (u.searchParams.get("preview") === "1" && !token) return { error: "renderUrl asks for a preview but carries no pt" };
  return { origin: u.origin, token };
}

export class JobQueue {
  private running = 0;
  private waiting: (() => void)[] = [];
  constructor(private readonly limit: number) {}
  get depth() {
    return this.waiting.length;
  }
  get active() {
    return this.running;
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}

/** Everything the worker answers is scrubbed of anything token-shaped: a preview token must not come back in a report or an error. */
const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(redactSecrets(JSON.stringify(body)));
};

async function readJson(req: IncomingMessage, limit = 2_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > limit) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

export function startServer(cfg: ServerConfig = configFromEnv()) {
  if (cfg.host !== "127.0.0.1" && cfg.host !== "::1" && !cfg.token) throw new Error("QA_TOKEN is required when the worker listens on a non-loopback address");
  mkdirSync(cfg.outDir, { recursive: true });
  const queue = new JobQueue(cfg.concurrency);
  let browser: Browser | undefined;
  let jobsRun = 0;
  const getBrowser = async () => {
    if (!browser || !browser.isConnected()) browser = await launchBrowser();
    return browser;
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname === "/healthz") return send(res, 200, { ok: true, queued: queue.depth });
      if (cfg.token && !tokenOk(req.headers.authorization, cfg.token)) return send(res, 401, { error: "unauthorized" });

      const shot = url.pathname.match(/^\/qa\/([a-z0-9-]+)\/([\w.-]+\.png)$/);
      if (req.method === "GET" && shot) {
        const file = path.join(cfg.outDir, shot[1], shot[2]);
        if (!file.startsWith(cfg.outDir + path.sep) || !existsSync(file)) return send(res, 404, { error: "not found" });
        res.writeHead(200, { "content-type": "image/png" });
        return createReadStream(file).pipe(res);
      }
      if (req.method !== "POST" || url.pathname !== "/qa") return send(res, 404, { error: "not found" });

      const parsed = Body.safeParse(await readJson(req));
      if (!parsed.success) return send(res, 400, { error: "invalid request", issues: parsed.error.issues.slice(0, 5).map((i) => i.message) });
      const body = parsed.data;
      if (body.spec && !cfg.allowSpec) return send(res, 400, { error: "spec mode is disabled on this worker; send renderUrl" });
      if (body.renderUrl && !hostAllowed(body.renderUrl, cfg.allowedHostSuffixes, cfg.allowedLocalPorts)) return send(res, 400, { error: "renderUrl host is not allowed" });

      if (queue.depth >= cfg.maxQueue) return send(res, 429, { error: "queue full, retry later", queued: queue.depth });
      const split = body.renderUrl ? splitRenderUrl(body.renderUrl) : undefined;
      if (split && "error" in split) return send(res, 400, { error: split.error });
      const id = `qa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const viewports = body.viewports ? DEFAULT_VIEWPORTS.filter((v) => body.viewports!.includes(v.width)) : undefined;
      const report = await queue.run(async () => {
        const temp = body.spec ? tempSite(body.spec, { port: cfg.renderPort }) : undefined;
        try {
          const job = runQa({
            baseUrl: temp?.baseUrl ?? (split as { origin: string }).origin,
            preview: split && "token" in split && split.token ? { token: split.token, secret: cfg.renderSecret } : undefined,
            id,
            viewports: viewports?.length ? viewports : undefined,
            outDir: path.join(cfg.outDir, id),
            checkExternalLinks: body.checkExternalLinks,
            maxPages: body.maxPages,
            browser: getBrowser,
          });
          let timer: NodeJS.Timeout | undefined;
          const timeout = new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error("qa job timed out")), cfg.jobTimeoutMs)));
          try {
            return await Promise.race([job, timeout]);
          } finally {
            clearTimeout(timer);
          }
        } finally {
          temp?.cleanup();
        }
      });
      if (++jobsRun >= cfg.recycleAfterJobs && queue.active === 0 && queue.depth === 0) {
        jobsRun = 0;
        await browser?.close().catch(() => undefined);
        browser = undefined;
      }
      for (const v of report.viewports) for (const p of v.pages) if (p.screenshot) p.screenshot = `/qa/${id}/${path.basename(p.screenshot)}`;
      writeFileSync(path.join(cfg.outDir, id, "report.json"), redactSecrets(JSON.stringify(report))); // the copy on disk is scrubbed like the answer
      return send(res, 200, report);
    } catch (e) {
      const msg = (e as Error).message;
      if (e instanceof PreviewError) {
        // The draft could not be shown. Not a failed check and never a pass: the backend treats it as "QA unavailable".
        return send(res, 502, { error: "preview_unavailable", reason: msg });
      }
      if (/timed out/.test(msg)) {
        // a hung page can wedge the shared browser: drop it so the next job starts clean
        await browser?.close().catch(() => undefined);
        browser = undefined;
        return send(res, 504, { error: msg });
      }
      return send(res, 500, { error: msg.slice(0, 200) });
    }
  });
  server.listen(cfg.port, cfg.host);
  return { server, close: async () => { server.close(); await browser?.close(); } };
}
