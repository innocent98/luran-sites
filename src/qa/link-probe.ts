import http from "node:http";
import https from "node:https";
import net from "node:net";
import { isPrivateAddress, publicOnlyLookup } from "./net-policy";

/**
 * Status of a URL, or 0 when nothing answered (or the destination is not allowed).
 * `trustedOrigin` is the site under test: only it may be a loopback/`*.localhost` address (connected to 127.0.0.1 with
 * the Host header kept). Every other host must resolve to a public address (checked on the socket's own lookup).
 */
export function probe(url: string, opts: { timeoutMs?: number; method?: "GET" | "HEAD"; trustedOrigin?: string; /** sent to the trusted origin only (the QA worker's cookie and secret), never to another host */ trustedHeaders?: Record<string, string> } = {}): Promise<number> {
  return new Promise((resolve) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return resolve(0);
    }
    const local = opts.trustedOrigin === u.origin && (u.hostname === "localhost" || u.hostname.endsWith(".localhost"));
    if (!local && opts.trustedOrigin !== u.origin && (u.hostname === "localhost" || u.hostname.endsWith(".localhost"))) return resolve(0);
    // `lookup` is skipped by Node when the host is already an IP literal, so refuse private literals here
    const literal = u.hostname.replace(/^\[|\]$/g, "");
    if (!local && net.isIP(literal) && isPrivateAddress(literal)) return resolve(0);
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(
      { hostname: local ? (process.env.QA_LOOPBACK_HOST ?? "127.0.0.1") : u.hostname, port: u.port || undefined, path: u.pathname + u.search, method: opts.method ?? "GET", headers: { host: u.host, "user-agent": "luran-qa/1.0", ...(opts.trustedOrigin === u.origin ? opts.trustedHeaders : {}) }, timeout: opts.timeoutMs ?? 6000, ...(local ? {} : { lookup: publicOnlyLookup }) },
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

const safeOrigin = (u: string) => {
  try {
    return new URL(u).origin;
  } catch {
    return "";
  }
};

/** Probe many URLs with bounded concurrency. External hosts try HEAD then GET (some servers reject HEAD). */
export async function probeAll(
  urls: string[],
  opts: { concurrency?: number; external?: boolean; trustedOrigin?: string; trustedHeaders?: Record<string, string>; /** the URL actually requested for a link on the trusted origin (the draft needs `?preview=1`); results stay keyed by the link */ rewriteTrusted?: (url: string) => string } = {},
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const queue = [...new Set(urls)];
  const worker = async () => {
    for (let url = queue.pop(); url; url = queue.pop()) {
      const target = opts.rewriteTrusted && opts.trustedOrigin && safeOrigin(url) === opts.trustedOrigin ? opts.rewriteTrusted(url) : url;
      const base = { trustedOrigin: opts.trustedOrigin, trustedHeaders: opts.trustedHeaders };
      let st = await probe(target, { method: opts.external ? "HEAD" : "GET", ...base });
      if (opts.external && (st === 0 || st === 405 || st === 403 || st === 501)) st = (await probe(target, { method: "GET", ...base })) || st;
      out.set(url, st);
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker));
  return out;
}
