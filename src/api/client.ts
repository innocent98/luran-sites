/**
 * Client for the Luran public API (docs/public-api.md). Server-only.
 *   fetchByHost : the ISR path (Next data cache, tagged host:<host>, 60 s safety TTL)
 *   peekHost    : the proxy's cheap gate (own in-memory TTL; last good copy served for 24 h when the API is down)
 */
import { parseSiteSpec, type SiteSpec } from "@/spec";
import { validateBundle, type Bundle } from "@/bundle/schema";
import { apiBase, BY_HOST_TTL_S, rendererKey, sourceMode } from "./config";
import { Bound, ByHostResponse, ErrorEnvelope, HostsResponse, SecureHostResponse } from "./schema";
import { EMPTY_BOUND } from "@/blocks/lib/bound";
import { normalizeHost } from "./host";
import { mayBeWebsite } from "@/secure/host";
import { loadSite } from "@/app/site-store";
import { slugFromHost } from "@/app/site-store";

export type Plan = { poweredByRequired: boolean };
export type Resolved =
  | { kind: "published"; siteId: string; versionId: string; etag: string; host: string; primaryHost: string; publishedAt: string | null; spec: SiteSpec; bound: Bound; plan: Plan }
  | { kind: "published_bundle"; siteId: string; versionId: string; etag: string; host: string; primaryHost: string; publishedAt: string | null; bundle: Bundle; partsHash: string | null; widget?: { tenantId: string; publicKey: string } | null; photoCredits?: unknown; bound: Bound; plan: Plan }
  | { kind: "unpublished"; siteId: string }
  | { kind: "suspended"; siteId: string; reason: "abuse" | "plan_lapsed" | "owner_paused" }
  | { kind: "not_found" }
  | { kind: "invalid_spec"; siteId: string; codes: string[] };

/** Thrown when the API cannot be reached or misbehaves: the caller keeps serving what it has. */
export class UpstreamError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

const headers = () => ({ accept: "application/json", "x-renderer-key": rendererKey() });
const TIMEOUT_MS = 4000;

/** Pure: turns a by-host response body into a Resolved (shared by both paths and by tests). */
export function interpretByHost(body: unknown, allowDraft = false): Resolved {
  const parsed = ByHostResponse.safeParse(body);
  if (!parsed.success) throw new UpstreamError(`by-host response failed validation: ${parsed.error.issues[0]?.path.join(".")}`);
  const r = parsed.data;
  if (r.state === "draft" && !allowDraft) throw new UpstreamError("draft state on a by-host response");
  if (r.state === "unpublished") return { kind: "unpublished", siteId: r.siteId };
  if (r.state === "suspended") return { kind: "suspended", siteId: r.siteId, reason: r.suspension?.reason ?? "owner_paused" };
  if ((!r.spec && !r.bundle) || !r.bound) throw new UpstreamError("published response without spec, bundle or bound");
  if (r.bundle) {
    // A bundle wins over a spec: a version written by the chat builder may still carry a legacy spec until stream S8.
    const b = validateBundle(r.bundle);
    if (!b.ok) return { kind: "invalid_spec", siteId: r.siteId, codes: [...new Set(b.errors.slice(0, 20).map((e) => e.code))] };
    return { kind: "published_bundle", siteId: r.siteId, versionId: r.versionId, etag: r.etag, host: r.host, primaryHost: r.primaryHost, publishedAt: r.publishedAt, bundle: b.bundle, partsHash: r.partsHash ?? r.parts_hash ?? null, widget: r.widget ?? null, photoCredits: r.photoCredits ?? [], bound: r.bound, plan: r.plan };
  }
  const spec = parseSiteSpec(r.spec);
  if (!spec.ok) return { kind: "invalid_spec", siteId: r.siteId, codes: [...new Set(spec.errors.slice(0, 20).map((e) => e.code))] };
  return { kind: "published", siteId: r.siteId, versionId: r.versionId, etag: r.etag, host: r.host, primaryHost: r.primaryHost, publishedAt: r.publishedAt, spec: spec.spec, bound: r.bound, plan: r.plan };
}

async function callByHost(host: string, init: RequestInit & { next?: unknown }): Promise<Resolved> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/public/sites/by-host?host=${encodeURIComponent(host)}`, { ...init, headers: headers(), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new UpstreamError(`by-host unreachable: ${(e as Error).message}`);
  }
  if (res.status === 404) {
    const body = ErrorEnvelope.safeParse(await res.json().catch(() => null));
    if (body.success && body.data.error.code === "site_not_found") return { kind: "not_found" };
    throw new UpstreamError("404 without site_not_found", 404);
  }
  if (!res.ok) throw new UpstreamError(`by-host ${res.status}`, res.status);
  return interpretByHost(await res.json().catch(() => null));
}

/** Disk mode: the spike's `sites/<slug>.json` store, so the editor harness and the QA CLI keep working. */
async function fromDisk(host: string): Promise<Resolved> {
  const slug = slugFromHost(host);
  if (!slug) return { kind: "not_found" };
  const res = await loadSite(slug);
  if (res.status === "not_found") return { kind: "not_found" };
  if (res.status === "invalid") return { kind: "invalid_spec", siteId: slug, codes: ["invalid"] };
  return { kind: "published", siteId: slug, versionId: "disk", etag: "disk", host, primaryHost: host, publishedAt: null, spec: res.spec, bound: EMPTY_BOUND, plan: { poweredByRequired: false } };
}

/** ISR path. Tagged `host:<host>` so POST /api/revalidate can purge it. */
export async function fetchByHost(host: string): Promise<Resolved> {
  if (sourceMode() === "disk") return fromDisk(host);
  return callByHost(host, { next: { revalidate: BY_HOST_TTL_S, tags: [`host:${host}`] } } as RequestInit);
}

/** Preview/dynamic path: never cached. */
export async function fetchByHostFresh(host: string): Promise<Resolved> {
  if (sourceMode() === "disk") return fromDisk(host);
  return callByHost(host, { cache: "no-store" });
}

/** Preview: one specific (possibly unpublished) version. Never cached. */
export async function fetchVersion(siteId: string, versionId: string): Promise<Resolved> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/public/sites/${encodeURIComponent(siteId)}/versions/${encodeURIComponent(versionId)}`, { headers: headers(), signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  } catch (e) {
    throw new UpstreamError(`version unreachable: ${(e as Error).message}`);
  }
  if (res.status === 404) return { kind: "not_found" };
  if (!res.ok) throw new UpstreamError(`version ${res.status}`, res.status);
  return interpretByHost(await res.json().catch(() => null), true);
}

export async function fetchSiteHosts(siteId: string): Promise<string[]> {
  const res = await fetch(`${apiBase()}/public/sites/${encodeURIComponent(siteId)}/hosts`, { headers: headers(), signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
  if (res.status === 404) return [];
  if (!res.ok) throw new UpstreamError(`hosts ${res.status}`, res.status);
  const body = HostsResponse.safeParse(await res.json().catch(() => null));
  if (!body.success) throw new UpstreamError("hosts response failed validation");
  return body.data.hosts;
}

// ---------------------------------------------------------------- the proxy's gate

export type Gate =
  | { kind: "published"; siteId: string; primaryHost: string; format: "spec" | "bundle" }
  | { kind: "unpublished"; siteId: string }
  | { kind: "suspended"; siteId: string; reason: "abuse" | "plan_lapsed" | "owner_paused" }
  | { kind: "not_found" }
  | { kind: "invalid_spec"; siteId: string };

type GateEntry = { at: number; gate: Gate };
const GATE_TTL_MS = 15_000;
const STALE_MS = 24 * 3600 * 1000;
// Shared through globalThis: the proxy and the route handlers are separate bundles in one Node process.
const g = globalThis as unknown as { __lsGate?: Map<string, GateEntry> };
const gates = () => (g.__lsGate ??= new Map());

export function clearGate(host?: string) {
  if (host) {
    gates().delete(host);
    secureGates().delete(host);
  } else {
    gates().clear();
    secureGates().clear();
  }
}

function toGate(r: Resolved): Gate {
  switch (r.kind) {
    case "published":
      return { kind: "published", siteId: r.siteId, primaryHost: r.primaryHost, format: "spec" };
    case "published_bundle":
      return { kind: "published", siteId: r.siteId, primaryHost: r.primaryHost, format: "bundle" };
    case "invalid_spec":
      return { kind: "invalid_spec", siteId: r.siteId };
    default:
      return r;
  }
}

/** The proxy asks this for every tenant request. Throws UpstreamError only when there is no copy to fall back on. */
export async function peekHost(host: string): Promise<Gate> {
  const m = gates();
  const hit = m.get(host);
  const now = Date.now();
  if (hit && now - hit.at < GATE_TTL_MS) return hit.gate;
  try {
    const gate = toGate(sourceMode() === "disk" ? await fromDisk(host) : await callByHost(host, { cache: "no-store" }));
    m.set(host, { at: now, gate });
    if (m.size > 5000) m.delete(m.keys().next().value!);
    return gate;
  } catch (e) {
    if (hit && now - hit.at < STALE_MS) return hit.gate; // stale beats down
    throw e;
  }
}

// ---------------------------------------------------------------- the secure address

/** Which site a secure host belongs to. `offline`: there is a site, but it sells nothing now. */
export type SignIn = { enabled: boolean; required: boolean };
export type SecureGate = { kind: "secure"; siteId: string; publicHost: string; state: "published" | "offline"; signIn: SignIn } | { kind: "not_found" };

type SecureEntry = { at: number; gate: SecureGate };
const gs = globalThis as unknown as { __lsSecureGate?: Map<string, SecureEntry> };
const secureGates = () => (gs.__lsSecureGate ??= new Map());

async function callSecureHost(host: string): Promise<SecureGate> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/public/sites/secure-host?host=${encodeURIComponent(host)}`, { cache: "no-store", headers: headers(), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new UpstreamError(`secure-host unreachable: ${(e as Error).message}`);
  }
  if (res.status === 404) {
    // Only the API's own 404: a wrong base URL or an older API must not read as "no such shop".
    if (ErrorEnvelope.safeParse(await res.json().catch(() => null)).success) return { kind: "not_found" };
    throw new UpstreamError("404 without an error body", 404);
  }
  if (!res.ok) throw new UpstreamError(`secure-host ${res.status}`, res.status);
  const body = SecureHostResponse.safeParse(await res.json().catch(() => null));
  // `publicHost` becomes a Location header and the links of the page: a plain host name, never a `--secure` one or this one (a loop).
  if (!body.success || normalizeHost(body.data.publicHost) !== body.data.publicHost || !mayBeWebsite(body.data.publicHost) || body.data.publicHost === host) throw new UpstreamError("secure-host response failed validation");
  const enabled = body.data.signIn?.enabled === true; // a requirement counts only while sign-in is on
  return { kind: "secure", siteId: body.data.siteId, publicHost: body.data.publicHost, state: body.data.state, signIn: { enabled, required: enabled && body.data.signIn!.required } };
}

/** Like peekHost, for a secure host. Throws UpstreamError only when there is no copy to fall back on. */
export async function peekSecureHost(host: string): Promise<SecureGate> {
  if (sourceMode() === "disk") return { kind: "not_found" }; // the local file harness has no checkout
  const m = secureGates();
  const hit = m.get(host);
  const now = Date.now();
  if (hit && now - hit.at < GATE_TTL_MS) return hit.gate;
  try {
    const gate = await callSecureHost(host);
    m.set(host, { at: now, gate });
    if (m.size > 5000) m.delete(m.keys().next().value!);
    return gate;
  } catch (e) {
    if (hit && now - hit.at < STALE_MS) return hit.gate; // stale beats down
    throw e;
  }
}

// ---------------------------------------------------------------- which renderer shows a preview

type FormatEntry = { format: "spec" | "bundle" };
const gf = globalThis as unknown as { __lsFormats?: Map<string, FormatEntry> };
const formats = () => (gf.__lsFormats ??= new Map());

/**
 * Which renderer a preview version needs. A version is immutable, so its answer is cached for the life of the process
 * (bounded): only the first preview of a version downloads it. Anything unknown or unreachable answers "spec" (the old
 * path then 404s a bundle it cannot render, which is the safe failure).
 */
export async function previewFormat(siteId: string, versionId: string): Promise<"spec" | "bundle"> {
  if (sourceMode() === "disk") return "spec";
  const m = formats();
  const key = `${siteId}/${versionId}`;
  const hit = m.get(key);
  if (hit) return hit.format;
  try {
    const r = await fetchVersion(siteId, versionId);
    const format = r.kind === "published_bundle" ? "bundle" : "spec";
    m.set(key, { format });
    if (m.size > 2000) m.delete(m.keys().next().value!);
    return format;
  } catch {
    return "spec";
  }
}
