/** Loading a bundle site for the internal route handlers (src/app/lsb). Server only. */
import { headers } from "next/headers";
import { fetchByHost, fetchByHostFresh, fetchVersion, type Resolved } from "@/api/client";
import { sourceMode } from "@/api/config";
import { normalizeHost } from "@/api/host";
import type { PublishedBundle } from "./serve";

const decode = (raw: string) => {
  try {
    return normalizeHost(decodeURIComponent(raw));
  } catch {
    return null;
  }
};

/** The host from an internal URL segment: it must already be normalised, so nothing odd is ever used as a key. */
export function hostParam(raw: string): string | null {
  const host = decode(raw);
  return host && host === raw ? host : null;
}

/** The published bundle of a host, or null (the proxy already answered every other state; a race is a plain 404). */
export async function loadPublishedBundle(host: string): Promise<PublishedBundle | null> {
  const r: Resolved = await fetchByHost(host);
  return r.kind === "published_bundle" ? r : null;
}

/** The version a signed preview asks for. The proxy verified the token and set x-luran-preview-ver; this re-checks the site. */
export async function loadPreviewBundle(host: string): Promise<PublishedBundle | null> {
  const live = await fetchByHostFresh(host); // only to learn which site this host belongs to
  if (live.kind === "not_found" || live.kind === "suspended") return null;
  if (sourceMode() === "disk") return live.kind === "published_bundle" ? live : null;
  const ver = (await headers()).get("x-luran-preview-ver");
  if (!ver) return null;
  const r = await fetchVersion(live.siteId, ver);
  if (r.kind !== "published_bundle" || r.siteId !== live.siteId) return null;
  return r;
}
