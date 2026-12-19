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

/** A copy of the headers without the QA secret. */
export const withoutQaHeader = (headers: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== QA_HEADER));

/** The same page URL with the preview flag, the way the editor's own links carry it. Never adds a token. */
export function withPreviewFlag(url: string | URL): string {
  const u = new URL(url);
  u.searchParams.set("preview", "1");
  return u.href;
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
