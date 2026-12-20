/**
 * The Luran chat widget on a bundle page, under the pinned CSP (`script-src 'self'`, `connect-src 'self'`).
 *
 *   /_luran/widget.js                 the vendored widget (public/luran-widget.js), same origin
 *   /_luran/widget-init.js            one line of `Luran.init(...)` with this site's tenant id and PUBLIC key
 *   /_luran/widget-api/widget/public/config/<tenantId>
 *                                     the widget's one API call, answered by us: GET only, the tenant comes from the HOST (the id in
 *                                     the path must equal it), rate limited, and only the four public config fields leave
 *
 * The chat app itself is an iframe: its origin is the single extra `frame-src` of the CSP, set ONLY by LURAN_WIDGET_CHAT_ORIGIN.
 * A site without widget credentials, or an environment without that variable, gets no widget at all.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { widgetChatOrigin } from "@/api/security-headers";
import { clientIp } from "@/api/forms";
import type { PublishedBundle } from "./serve";

const PROD_API = "https://api.luranai.com/api/v1";
const STAGING_API = "https://staging-api.luranai.com/api/v1";
const TENANT = /^[A-Za-z0-9_-]{8,64}$/;

type Env = Record<string, string | undefined>;
const text = (v: string | undefined) => v?.trim() || undefined;

/** The chat app's URL: LURAN_WIDGET_CHAT_APP_URL, else `<chat origin>/widget`. Null unless it is on exactly the configured chat origin. */
export function chatAppUrl(env: Env = process.env): string | null {
  const origin = widgetChatOrigin(env);
  if (!origin) return null;
  const url = text(env.LURAN_WIDGET_CHAT_APP_URL) ?? `${origin}/widget`;
  try {
    return new URL(url).origin === origin ? url : null;
  } catch {
    return null;
  }
}

/** Upstream Luran API base: LURAN_WIDGET_API_BASE (https; http only outside production), else the environment's default. */
export function widgetApiBase(env: Env = process.env): string | null {
  const given = text(env.LURAN_WIDGET_API_BASE);
  if (!given) return text(env.LURAN_WIDGET_ENV)?.toLowerCase() === "staging" ? STAGING_API : PROD_API;
  try {
    const u = new URL(given);
    if (u.protocol === "https:" || (u.protocol === "http:" && env.NODE_ENV !== "production")) return given.replace(/\/+$/, "");
  } catch {
    /* fall through */
  }
  return null;
}

export const widgetEnabled = (site: Pick<PublishedBundle, "widget">, env: Env = process.env): boolean => !!site.widget && chatAppUrl(env) !== null;

const JS = { "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" };
const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });

/** /_luran/widget.js: the vendored widget file. Not content addressed, so only a short cache. */
export function widgetScriptResponse(file = path.join(process.cwd(), "public", "luran-widget.js")): Response {
  try {
    return new Response(readFileSync(file), { headers: { ...JS, "cache-control": "public, max-age=3600" } });
  } catch {
    return notFound();
  }
}

/** /_luran/widget-init.js for this site, or 404 when it has no widget here. */
export function widgetInitResponse(site: Pick<PublishedBundle, "widget">, env: Env = process.env): Response {
  const app = chatAppUrl(env);
  if (!site.widget || !app) return notFound();
  const opts = JSON.stringify({ tenantId: site.widget.tenantId, apiKey: site.widget.publicKey, apiBaseUrl: "/_luran/widget-api", chatAppUrl: app });
  // The widget builds `<apiBaseUrl>/widget/public/config/<tenant>` and wants a full URL: make it absolute from the page's own origin.
  const body = `(function(){var L=window.Luran;if(!L||L.isInitialized())return;var o=${opts};o.apiBaseUrl=location.origin+o.apiBaseUrl;L.init(o)})();\n`;
  return new Response(body, { headers: { ...JS, "cache-control": "public, max-age=60" } });
}

// ---------------------------------------------------------------- config proxy
const POSITIONS = ["bottom-right", "bottom-left", "top-right", "top-left"];
const memo = new Map<string, { at: number; body: string }>();
const MEMO_MS = 60_000;

const WINDOW_MS = 60_000;
const LIMIT = 30;
const hits = new Map<string, { start: number; n: number }>();
/** Per client address and host: 30 requests a minute. Per process, bounded. */
function limited(key: string, now: number): boolean {
  const h = hits.get(key);
  if (!h || now - h.start >= WINDOW_MS) {
    if (hits.size > 5000) hits.delete(hits.keys().next().value!);
    hits.set(key, { start: now, n: 1 });
    return false;
  }
  return ++h.n > LIMIT;
}
export const resetWidgetState = () => {
  memo.clear();
  hits.clear();
};

const json = (status: number, body: unknown, cache = "no-store") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache, "x-content-type-options": "nosniff", ...(status === 429 ? { "retry-after": "60" } : {}) } });

/** The four public fields, validated. Everything else the API sends is dropped. */
function publicConfig(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.tenant_id !== "string") return null;
  return {
    tenant_id: r.tenant_id,
    position: POSITIONS.includes(r.position as string) ? r.position : "bottom-right",
    primary_color: typeof r.primary_color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(r.primary_color) ? r.primary_color : "#2563eb",
    greeting_message: typeof r.greeting_message === "string" ? Array.from(r.greeting_message).slice(0, 200).join("") : null,
  };
}

export async function widgetConfigResponse(site: Pick<PublishedBundle, "widget" | "host">, tenant: string, headers: Headers, env: Env = process.env, now = Date.now()): Promise<Response> {
  if (!site.widget || !chatAppUrl(env) || !TENANT.test(tenant) || tenant !== site.widget.tenantId) return json(404, { error: { code: "not_found", message: "Not found." } });
  const ip = clientIp(headers, env);
  // Fail closed, like the form handler: an address we cannot read must not share one "unknown" bucket with every other visitor.
  if (!ip.ok) return json(503, { error: { code: "unavailable", message: "Chat is not available." } });
  if (limited(`${site.host}|${ip.ip}`, now)) return json(429, { error: { code: "rate_limited", message: "Too many requests." } });
  const hit = memo.get(site.widget.tenantId);
  if (hit && now - hit.at < MEMO_MS) return new Response(hit.body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60", "x-content-type-options": "nosniff" } });
  const base = widgetApiBase(env);
  if (!base) return json(503, { error: { code: "unavailable", message: "Chat is not available." } });
  try {
    const res = await fetch(`${base}/widget/public/config/${encodeURIComponent(site.widget.tenantId)}`, {
      headers: { "x-api-key": site.widget.publicKey, accept: "application/json" },
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (!res.ok) return json(res.status === 404 ? 404 : 502, { error: { code: "upstream", message: "Chat is not available." } });
    const cfg = publicConfig(await res.json());
    if (!cfg) return json(502, { error: { code: "upstream", message: "Chat is not available." } });
    const body = JSON.stringify(cfg);
    memo.set(site.widget.tenantId, { at: now, body });
    return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=60", "x-content-type-options": "nosniff" } });
  } catch {
    return json(502, { error: { code: "upstream", message: "Chat is not available." } });
  }
}
