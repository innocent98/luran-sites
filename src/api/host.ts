import { sitesDomain } from "./config";

const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** Lowercase, no port, no trailing dot, IDN as punycode. Returns null for anything that is not a hostname. */
export function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let h = raw.trim().toLowerCase();
  // IPv6 literals are never tenants.
  if (h.startsWith("[")) return null;
  h = h.replace(/:\d{1,5}$/, "").replace(/\.$/, "");
  if (!h || /[\s/\\?#@%]/.test(h)) return null;
  try {
    h = new URL(`http://${h}`).hostname; // punycode via WHATWG URL
  } catch {
    return null;
  }
  return HOST_RE.test(h) ? h : null;
}

/** Hosts that serve the renderer itself (landing page, editor, /api/*), never a tenant site. */
export function isRendererHost(host: string): boolean {
  const extra = (process.env.RENDERER_HOSTS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return host === sitesDomain() || host === "127.0.0.1" || host === "0.0.0.0" || extra.includes(host);
}
