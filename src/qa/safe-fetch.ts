/**
 * Fetch for the QA worker's own (Node-side) requests on behalf of a tenant page. Replaces Playwright's `route.fetch()`,
 * which follows redirects inside Node and so let a 30x answer from a public host steer the worker to an internal
 * address after the egress policy had only looked at the first URL.
 *
 * Rules, per hop (the first request and every redirect target, up to `maxHops`):
 *  - http(s) only, no credentials in the URL (`NetPolicy.allows`);
 *  - the host must pass the policy (public IP literal, or a name that resolves only to public addresses);
 *  - the connection itself goes through `publicOnlyLookup`, which resolves and vets the addresses in the SAME call the
 *    socket then connects with. That is the pin against DNS rebinding: there is no second, unchecked resolution.
 * Automatic redirects are never followed; a redirect is read, checked and only then requested.
 */
import http from "node:http";
import https from "node:https";
import { publicOnlyLookup, type NetPolicy } from "./net-policy";

export type SafeFetchOptions = {
  policy: NetPolicy;
  /** Redirects followed before giving up (the first request is hop 0). */
  maxHops?: number;
  /** Idle timeout per socket (no bytes for this long). */
  timeoutMs?: number;
  /** Overall deadline for the WHOLE call: every hop and every body. A slow-drip server cannot hold a job past this. */
  totalTimeoutMs?: number;
  maxBytes?: number;
  headers?: Record<string, string>;
  method?: "GET" | "HEAD";
  /** Test seam: the socket-level DNS lookup. Defaults to the public-only lookup. */
  lookup?: typeof publicOnlyLookup;
};

export type SafeFetchResult =
  | { ok: true; status: number; headers: Record<string, string>; body: Buffer; url: string; hops: number }
  | { ok: false; reason: "blocked" | "too_many_redirects" | "too_large" | "network" | "bad_redirect"; url: string; hops: number };

const REDIRECT = new Set([301, 302, 303, 307, 308]);
/** Headers a tenant page's request may carry that must not be replayed from the worker to another origin. */
const DROP = new Set(["host", "cookie", "authorization", "proxy-authorization", "content-length", "connection", "x-luran-qa"]);

/** Response headers that describe the Node-side connection, not the body handed to the page. */
const HOP_BY_HOP = new Set(["transfer-encoding", "connection", "keep-alive", "content-length", "content-encoding"]);

export const DEFAULT_MAX_HOPS = 5;

function once(url: URL, o: Required<Pick<SafeFetchOptions, "timeoutMs" | "maxBytes" | "method">> & { deadline: number; headers: Record<string, string>; lookup: typeof publicOnlyLookup }) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer } | "too_large" | "network">((resolve) => {
    const lib = url.protocol === "https:" ? https : http;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.headers)) if (!DROP.has(k.toLowerCase())) headers[k] = v;
    headers["user-agent"] ??= "luran-qa/1.0";
    headers["accept-encoding"] = "identity"; // the body is handed to the page as-is, so ask for it undecoded-free
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const req = lib.request(
      { hostname: host, port: url.port || undefined, path: url.pathname + url.search, method: o.method, headers: { ...headers, host: url.host }, timeout: o.timeoutMs, lookup: o.lookup as never, setHost: false },
      (res) => {
        const chunks: Buffer[] = [];
        let n = 0;
        res.on("data", (c: Buffer) => {
          n += c.length;
          if (n > o.maxBytes) {
            res.destroy();
            resolve("too_large");
          } else chunks.push(c);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on("error", () => resolve("network"));
      },
    );
    // the socket idle timeout alone does not bound a response that trickles bytes: also stop at the overall deadline
    const left = Math.max(1, o.deadline - Date.now());
    const deadlineTimer = setTimeout(() => {
      req.destroy();
      resolve("network");
    }, left);
    req.on("close", () => clearTimeout(deadlineTimer));
    req.on("timeout", () => {
      req.destroy();
      resolve("network");
    });
    req.on("error", () => resolve("network"));
    req.end();
  });
}

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const maxHops = opts.maxHops ?? DEFAULT_MAX_HOPS;
  const o = { timeoutMs: opts.timeoutMs ?? 15_000, deadline: Date.now() + (opts.totalTimeoutMs ?? 30_000), maxBytes: opts.maxBytes ?? 15_000_000, method: opts.method ?? "GET", headers: opts.headers ?? {}, lookup: opts.lookup ?? publicOnlyLookup };
  let current = rawUrl;
  for (let hop = 0; hop <= maxHops; hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      return { ok: false, reason: hop === 0 ? "blocked" : "bad_redirect", url: current, hops: hop };
    }
    // `NetPolicy.allows` refuses private IP literals (Node never consults `lookup` for a literal, so this is the only gate for
    // them; the URL parser has already normalised decimal, octal and hex spellings to dotted form), odd schemes and credentials
    if (!(await opts.policy.allows(u.href)) || (u.protocol !== "http:" && u.protocol !== "https:")) {
      return { ok: false, reason: "blocked", url: u.href, hops: hop };
    }
    if (Date.now() >= o.deadline) return { ok: false, reason: "network", url: u.href, hops: hop };
    const res = await once(u, o);
    if (res === "too_large" || res === "network") return { ok: false, reason: res, url: u.href, hops: hop };
    const location = res.headers.location;
    if (REDIRECT.has(res.status) && location) {
      if (hop === maxHops) return { ok: false, reason: "too_many_redirects", url: u.href, hops: hop };
      try {
        current = new URL(location, u).href; // relative Location resolves against the current hop
      } catch {
        return { ok: false, reason: "bad_redirect", url: u.href, hops: hop };
      }
      continue;
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) if (typeof v === "string" && !HOP_BY_HOP.has(k)) headers[k] = v;
    return { ok: true, status: res.status, headers, body: res.body, url: u.href, hops: hop };
  }
  return { ok: false, reason: "too_many_redirects", url: current, hops: maxHops };
}
