/**
 * Site store: resolves a Host header to a slug and loads `sites/<slug>.json`.
 * Every load is validated with the SiteSpec zod schema; the parsed result is cached for a short
 * TTL AND keyed by file mtime, so a hot edit (the editor writes the file) shows within a second
 * without re-parsing on every request.
 *
 * In production this is where the spec would come from the Luran API / DB instead of disk.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { parseSiteSpec, type SiteSpec } from "@/spec";

export type LoadResult =
  | { status: "ok"; spec: SiteSpec }
  | { status: "not_found" }
  | { status: "invalid"; issues: { path: string; message: string }[] };

const SITES_DIR = path.join(process.cwd(), "sites");
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const TTL_MS = 1000;

/** `adebayo-fashion.localhost:3100` -> `adebayo-fashion`. Bare `localhost` -> null (landing page). */
export function slugFromHost(hostHeader: string | null | undefined): string | null {
  if (!hostHeader) return null;
  const host = hostHeader.split(":")[0].toLowerCase();
  const base = (process.env.SITES_DOMAIN ?? "localhost").toLowerCase();
  if (host === base) return null;
  const suffix = `.${base}`;
  if (!host.endsWith(suffix)) return null;
  const label = host.slice(0, -suffix.length);
  // Only a single subdomain label is a tenant; a.b.localhost is not.
  return SLUG_RE.test(label) ? label : null;
}

const cache = new Map<string, { at: number; mtimeMs: number; result: LoadResult }>();

export async function loadSite(slug: string): Promise<LoadResult> {
  // The slug becomes a file name: never let anything but a plain label through (no ../, no /).
  if (!SLUG_RE.test(slug)) return { status: "not_found" };
  const hit = cache.get(slug);
  const now = Date.now();
  if (hit && now - hit.at < TTL_MS) return hit.result;

  const file = path.join(SITES_DIR, `${slug}.json`);
  let mtimeMs: number;
  try {
    mtimeMs = (await stat(file)).mtimeMs;
  } catch {
    cache.delete(slug);
    return { status: "not_found" };
  }
  if (hit && hit.mtimeMs === mtimeMs) {
    hit.at = now;
    return hit.result;
  }

  let result: LoadResult;
  try {
    const raw = JSON.parse(await readFile(file, "utf8"));
    // parseSiteSpec upgrades older documents (schema_version) before validating.
    const parsed = parseSiteSpec(raw);
    result = parsed.ok
      ? { status: "ok", spec: parsed.spec }
      : { status: "invalid", issues: parsed.errors.slice(0, 12).map((e) => ({ path: e.path || "(root)", message: e.message })) };
  } catch {
    result = { status: "invalid", issues: [{ path: "(file)", message: "The site file is not valid JSON." }] };
  }
  cache.set(slug, { at: now, mtimeMs, result });
  return result;
}

/** Slugs of every site on disk (for the bare-host landing page). */
export async function listSiteSlugs(): Promise<string[]> {
  try {
    const files = await readdir(SITES_DIR);
    return files
      .filter((f) => f.endsWith(".json") && !f.startsWith("_"))
      .map((f) => f.slice(0, -5))
      .filter((s) => SLUG_RE.test(s))
      .sort();
  } catch {
    return [];
  }
}
