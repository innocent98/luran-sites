/**
 * One measured workload, run in its own process so the parent can sample the whole process tree (node + Chromium).
 *   tsx scripts/qa-resource-child.ts generate|publish <site> <runs>
 *  generate: what the generate-time QA does: 3 viewports, every page, screenshots, pixel contrast, axe.
 *  publish:  what the publish check does: smoke checks + the 360px mobile budget (no screenshots, axe, pixel pass).
 * Prints one JSON line with per-run wall times. Runs share one Chromium (like the real worker) unless `--cold` (a launch per run).
 */
import { readFileSync } from "node:fs";
import http from "node:http";
import { launchBrowser } from "../src/qa/browser";
import { runQa } from "../src/qa/runner";
import { tempSite } from "../src/qa/render-target";
import { probe } from "../src/qa/link-probe";
import { runSmoke } from "../src/qa/smoke";

// Third-party demo photos (picsum) are replayed from a local cache so the numbers measure CPU/RAM, not the network; wall time is therefore a lower bound.
const cache = process.env.QA_IMAGE_CACHE ?? ".qa-cache/images";

function viaLoopbackHost(url: string, host: string, s0: number): Promise<{ status: number; contentType: string; body: string; ms: number }> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port: u.port, path: u.pathname + u.search, headers: { host: u.host } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, contentType: String(res.headers["content-type"] ?? ""), body, ms: Date.now() - s0 }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function main() {
  const [scenario, site, runsArg] = process.argv.slice(2);
  const runs = Number(runsArg ?? 1);
  const cold = process.argv.includes("--cold");
  const spec = JSON.parse(readFileSync(`sites/${site}.json`, "utf8"));
  const browser = cold ? undefined : await launchBrowser();
  const walls: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = tempSite(spec);
    const t0 = Date.now();
    try {
      const b = browser ?? (await launchBrowser());
      if (scenario === "generate") {
        await runQa({ baseUrl: t.baseUrl, browser: b, outDir: "/tmp/qa-resource-shots", maxPages: 6, imageCacheDir: cache });
      } else {
        const pagePaths = ["/", ...spec.pages.filter((p: { slug: string }) => p.slug).map((p: { slug: string }) => `/${p.slug}`)];
        await runSmoke(
          { baseUrl: t.baseUrl, pagePaths, chat: { enabled: false } },
          {
            fetchText: async (url) => {
              const s0 = Date.now();
              if (!process.env.QA_LOOPBACK_HOST) {
                const r = await fetch(url); // *.localhost resolves to loopback on the host
                return { status: r.status, contentType: r.headers.get("content-type") ?? "", body: await r.text(), ms: Date.now() - s0 };
              }
              return await viaLoopbackHost(url, process.env.QA_LOOPBACK_HOST, s0); // Docker: the renderer is on the host
            },
            mobileMetrics: async (paths) => {
              const rep = await runQa({ baseUrl: t.baseUrl, browser: b, viewports: [{ width: 360, height: 740, name: "mobile" }], pages: paths, skipAxe: true, skipPixelContrast: true, imageCacheDir: cache });
              const out: Record<string, never> = {};
              for (const p of rep.viewports[0].pages) (out as Record<string, unknown>)[p.slug ? `/${p.slug}` : "/"] = p.metrics;
              return out;
            },
          },
        );
      }
      if (!browser) await b.close();
    } finally {
      t.cleanup();
    }
    walls.push(Date.now() - t0);
  }
  await browser?.close();
  void probe;
  console.log(JSON.stringify({ scenario, site, cold, walls }));
}
main().catch((e) => { console.error(e); process.exit(2); });
