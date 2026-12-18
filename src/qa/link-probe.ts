import http from "node:http";
import https from "node:https";

/** Status of a URL, or 0 when nothing answered. `*.localhost` is connected to 127.0.0.1 with the Host header kept. */
export function probe(url: string, opts: { timeoutMs?: number; method?: "GET" | "HEAD" } = {}): Promise<number> {
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return resolve(0);
    }
    const local = u.hostname === "localhost" || u.hostname.endsWith(".localhost");
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(
      { hostname: local ? "127.0.0.1" : u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: opts.method ?? "GET", headers: { host: u.host, "user-agent": "luran-qa/1.0" }, timeout: opts.timeoutMs ?? 6000 },
      (res) => {
        res.destroy();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(0);
    });
    req.on("error", () => resolve(0));
    req.end();
  });
}

/** Probe many URLs with bounded concurrency. External hosts try HEAD then GET (some servers reject HEAD). */
export async function probeAll(urls: string[], opts: { concurrency?: number; external?: boolean } = {}): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const queue = [...new Set(urls)];
  const worker = async () => {
    for (let url = queue.pop(); url; url = queue.pop()) {
      let st = await probe(url, { method: opts.external ? "HEAD" : "GET" });
      if (opts.external && (st === 0 || st === 405 || st === 403 || st === 501)) st = (await probe(url, { method: "GET" })) || st;
      out.set(url, st);
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker));
  return out;
}
