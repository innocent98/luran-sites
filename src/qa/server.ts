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
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Browser } from "playwright-core";
import { launchBrowser } from "./browser";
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

export type ServerConfig = { port: number; /** listen address; 127.0.0.1 unless the service runs in a container (then 0.0.0.0, and a token is mandatory) */ host: string; /** accept `spec` bodies (needs a renderer on the same machine sharing `sites/`); off in the container image */ allowSpec: boolean; /** Ports a `*.localhost` render URL may use (the renderer's). */ allowedLocalPorts: number[]; token?: string; concurrency: number; jobTimeoutMs: number; /** reject with 429 once this many jobs are waiting */ maxQueue: number; /** close and relaunch Chromium after this many jobs (bounds slow memory growth) */ recycleAfterJobs: number; outDir: string; allowedHostSuffixes: string[]; renderPort: number };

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
  };
}

export function hostAllowed(url: string, suffixes: string[], localPorts?: number[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  // a loopback render URL may only target the renderer's own port, never another local service
  if (localPorts && (u.hostname === "localhost" || u.hostname.endsWith(".localhost")) && !localPorts.includes(Number(u.port || (u.protocol === "https:" ? 443 : 80)))) return false;
  return suffixes.some((s) => (s.startsWith(".") ? u.hostname.endsWith(s) : u.hostname === s));
}

function tokenOk(header: string | undefined, token: string): boolean {
  const given = Buffer.from((header ?? "").replace(/^Bearer /i, ""));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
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

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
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
      const id = `qa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const viewports = body.viewports ? DEFAULT_VIEWPORTS.filter((v) => body.viewports!.includes(v.width)) : undefined;
      const report = await queue.run(async () => {
        const temp = body.spec ? tempSite(body.spec, { port: cfg.renderPort }) : undefined;
        try {
          const job = runQa({
            baseUrl: temp?.baseUrl ?? body.renderUrl!,
            id,
            viewports: viewports?.length ? viewports : undefined,
            outDir: path.join(cfg.outDir, id),
            checkExternalLinks: body.checkExternalLinks,
            maxPages: body.maxPages,
            browser: await getBrowser(),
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
      writeFileSync(path.join(cfg.outDir, id, "report.json"), JSON.stringify(report));
      return send(res, 200, report);
    } catch (e) {
      const msg = (e as Error).message;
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
