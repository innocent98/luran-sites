/**
 * How the QA worker sees a DRAFT, not the published site (docs/qa/service.md, "Checking a draft").
 *
 * The backend sends `renderUrl = https://<slug>.<sites domain>/?preview=1&pt=<signed preview token>`. The renderer shows
 * a draft only for a request that carries a valid token (exchanged for the `luran_pv` cookie) and, since the preview
 * hardening, only when the browser says it is loading an iframe (`Sec-Fetch-Dest`). The worker's headless Chromium
 * loads pages as top-level documents and cannot change that header, so:
 *
 *  1. The token is exchanged ONCE per job, by the worker itself in Node (this file), not by Chromium. The request
 *     carries no `Sec-Fetch-Dest`, and the shared secret `X-Luran-Qa` (the renderer's `QA_RENDER_SECRET`).
 *     Chromium therefore never sees the token: it cannot end up in a page, a request log, a finding or a screenshot name.
 *  2. The cookie it earns is put in each viewport's browser context; every request Chromium makes to the render origin
 *     (and ONLY that origin) gets the secret header, so the renderer treats those loads as the worker's.
 *  3. Every page of the crawl is requested with `?preview=1`, and the page must say it is a draft (`data-preview="1"`).
 *     If it does not, the job fails as `PreviewError`: a verdict about the wrong page is worse than none.
 *
 * Trust: the render origin is the only host the secret and cookie are ever sent to. Cross-origin requests keep going
 * through safeFetch (Node-side, every hop vetted, connection pinned to a public address), which never replays them.
 */
import http from "node:http";
import https from "node:https";
import { publicOnlyLookup } from "./net-policy";

export const QA_HEADER = "x-luran-qa";
export const PV_COOKIE = "luran_pv";

/** The draft could not be shown to the worker. The caller must treat the check as unavailable, never as passed. */
export class PreviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreviewError";
  }
}

export type PreviewAuth = {
  /** The signed preview token from the render URL's `pt`. Never logged, never put in a URL Chromium sees. */
  token: string;
  /** The renderer's `QA_RENDER_SECRET`. Without it the worker still tries (a renderer without the check accepts it). */
  secret?: string;
};

export type PreviewCookie = { name: string; value: string; /** epoch seconds */ expires: number };

const isLocalHost = (h: string) => h === "localhost" || h.endsWith(".localhost");

/** The headers every request to the render origin carries for the worker (empty without a secret). */
export const qaHeaders = (auth?: PreviewAuth): Record<string, string> => (auth?.secret ? { [QA_HEADER]: auth.secret } : {});

/** The same page URL with the preview flag, the way the editor's own links carry it. Never adds a token. */
export function withPreviewFlag(url: string | URL): string {
  const u = new URL(url);
  u.searchParams.set("preview", "1");
  return u.href;
}

export type RenderResponse = { status: number; headers: Record<string, string | string[]>; body: Buffer };

/** Request headers that describe the browser's connection, not the request; never forwarded by `renderFetch`. */
const NOT_FORWARDED = new Set(["host", "connection", "content-length", "accept-encoding", "transfer-encoding", "keep-alive", "proxy-authorization", "authorization"]);

/**
 * One request to the render origin, made by the worker in Node, **never following a redirect**: a 3xx is returned as it is,
 * so the browser sees it and every next hop comes back through the worker's route handler and egress policy. This is what
 * keeps Chromium from ever following a redirect off the render origin by itself (a published site with a custom domain
 * answers a 308 to it) carrying a header or reaching an address the policy has not vetted.
 * Resolves `null` when nothing usable came back (the caller aborts the request).
 */
export function renderFetch(base: URL, url: URL, o: { method: string; headers: Record<string, string>; body?: Buffer | null; timeoutMs?: number; maxBytes?: number }): Promise<RenderResponse | null> {
  if (url.origin !== base.origin) return Promise.resolve(null); // never a request to anything but the render origin
  const local = isLocalHost(base.hostname);
  if (base.protocol !== "https:" && !local) return Promise.resolve(null);
  const lib = base.protocol === "https:" ? https : http;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.headers)) if (!NOT_FORWARDED.has(k.toLowerCase())) headers[k] = v;
  headers["accept-encoding"] = "identity";
  const maxBytes = o.maxBytes ?? 15_000_000;
  return new Promise((resolve) => {
    const req = lib.request(
      {
        hostname: local ? (process.env.QA_LOOPBACK_HOST ?? "127.0.0.1") : base.hostname.replace(/^\[|\]$/g, ""),
        port: base.port || undefined,
        path: url.pathname + url.search,
        method: o.method,
        headers: { ...headers, host: base.host },
        timeout: o.timeoutMs ?? 20_000,
        ...(local ? {} : { lookup: publicOnlyLookup as never }),
        setHost: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let n = 0;
        res.on("data", (c: Buffer) => {
          n += c.length;
          if (n > maxBytes) {
            res.destroy();
            resolve(null);
          } else chunks.push(c);
        });
        res.on("end", () => {
          const out: Record<string, string | string[]> = {};
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined && !["transfer-encoding", "connection", "keep-alive", "content-length", "content-encoding"].includes(k)) out[k] = v;
          resolve({ status: res.statusCode ?? 0, headers: out, body: Buffer.concat(chunks) });
        });
        res.on("error", () => resolve(null));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
    if (o.body && o.body.length) req.write(o.body);
    req.end();
  });
}

export type RenderOutcome = { kind: "response"; res: RenderResponse } | { kind: "off-origin"; location: URL } | { kind: "failed" };

/**
 * `renderFetch`, following the redirects that stay on the render origin (at most 5), one hop at a time, in Node. A redirect that
 * leaves the render origin is NOT followed and NOT handed to the browser: Chromium follows a redirect it is given by itself,
 * without asking the route handler again, so the answer would reach an address nobody vetted. The caller gets `off-origin` and
 * decides (the worker reports it as a failed load, naming the origin it was sent to).
 * `headersFor(url)` supplies the headers for each hop (the QA secret only where it is needed, the cookie jar as it is then).
 */
export async function renderFetchFollowing(base: URL, url: URL, o: { method: string; headersFor: (hop: URL) => Promise<Record<string, string>>; body?: Buffer | null; maxHops?: number }): Promise<RenderOutcome> {
  let method = o.method;
  let body = o.body ?? null;
  let cur = url;
  for (let hop = 0; hop <= (o.maxHops ?? 5); hop++) {
    const res = await renderFetch(base, cur, { method, headers: await o.headersFor(cur), body });
    if (!res) return { kind: "failed" };
    const loc = res.status >= 300 && res.status < 400 ? res.headers.location : undefined;
    if (typeof loc !== "string" || !loc) return { kind: "response", res };
    let next: URL;
    try {
      next = new URL(loc, cur);
    } catch {
      return { kind: "failed" };
    }
    if (next.origin !== base.origin) return { kind: "off-origin", location: next };
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== "GET" && method !== "HEAD")) {
      method = "GET";
      body = null;
    }
    cur = next;
  }
  return { kind: "failed" };
}

/**
 * Exchanges the token for the preview cookie. Node-side; the connection is to the render origin only (the caller has
 * already checked the origin against the allow-list). A render origin that is not https is refused unless it is a
 * development `*.localhost` address, because the token and the secret must never cross a network in clear.
 */
export function exchangePreview(base: URL, auth: PreviewAuth, opts: { timeoutMs?: number; now?: number } = {}): Promise<PreviewCookie> {
  const local = isLocalHost(base.hostname);
  if (base.protocol !== "https:" && !local) return Promise.reject(new PreviewError("the render origin must be https to send a preview token"));
  const lib = base.protocol === "https:" ? https : http;
  const path = `/?preview=1&pt=${encodeURIComponent(auth.token)}`;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        hostname: local ? (process.env.QA_LOOPBACK_HOST ?? "127.0.0.1") : base.hostname.replace(/^\[|\]$/g, ""),
        port: base.port || undefined,
        path,
        method: "GET",
        headers: { host: base.host, "user-agent": "luran-qa/1.0", accept: "text/html", ...qaHeaders(auth) },
        timeout: opts.timeoutMs ?? 10_000,
        ...(local ? {} : { lookup: publicOnlyLookup as never }),
        setHost: false,
      },
      (res) => {
        res.resume(); // the body of a 303 is not needed
        const status = res.statusCode ?? 0;
        const cookies = ([] as string[]).concat(res.headers["set-cookie"] ?? []);
        const hit = cookies.find((c) => c.startsWith(`${PV_COOKIE}=`));
        if (status !== 303 || !hit) {
          // Nothing of the token or the secret in the message: only what the renderer answered.
          return reject(new PreviewError(`the renderer did not accept the preview link (answered ${status}${hit ? "" : ", no preview cookie"})`));
        }
        const value = hit.slice(PV_COOKIE.length + 1).split(";")[0];
        const maxAge = Number(/;\s*max-age=(\d+)/i.exec(hit)?.[1] ?? 900);
        resolve({ name: PV_COOKIE, value, expires: Math.floor((opts.now ?? Date.now()) / 1000) + Math.max(1, maxAge) });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new PreviewError("the renderer did not answer the preview link in time"));
    });
    req.on("error", () => reject(new PreviewError("the renderer could not be reached for the preview link")));
    req.end();
  });
}

/**
 * Playwright cookie for a context: host-only, httpOnly, like the one the renderer sets. `Secure` and `SameSite=None` only on
 * https (a development `http://*.localhost` origin does not get a Secure cookie back from Chromium).
 */
export const cookieForContext = (c: PreviewCookie, base: URL) => {
  const https = base.protocol === "https:";
  return { name: c.name, value: c.value, url: base.origin, httpOnly: true, secure: https, ...(https ? { sameSite: "None" as const } : {}), expires: c.expires };
};

/** Removes anything token-shaped from text that leaves the worker (reports, errors). */
export function redactSecrets(text: string): string {
  return text
    .replace(/([?&]pt=)[^&#"'\s\\]+/g, "$1[redacted]")
    .replace(/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, "[redacted-token]");
}
