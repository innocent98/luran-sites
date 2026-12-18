/** Shared by the ISR route (/t/[host]) and the dynamic preview route (/p/[host]). */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { fetchByHost, fetchByHostFresh, type Resolved } from "@/api/client";
import { normalizeHost } from "@/api/host";
import type { SiteSpec } from "@/spec";

export type TenantParams = { host: string; path?: string[] };

export type Published = Extract<Resolved, { kind: "published" }>;

/** Resolves a tenant request to a published site, or throws the right Next response. */
export async function loadTenant(params: Promise<TenantParams>, fresh = false): Promise<{ host: string; pageSlug: string; site: Published }> {
  const { host: rawHost, path } = await params;
  const host = normalizeHost(decodeURIComponent(rawHost));
  if (!host || host !== rawHost) notFound();
  const r = await (fresh ? fetchByHostFresh(host) : fetchByHost(host));
  // The proxy already answered every other state with its real status; a race lands here as a plain 404.
  if (r.kind !== "published") notFound();
  return { host, pageSlug: (path ?? []).map(decodeURIComponent).join("/"), site: r };
}

/** The "Powered by Luran" line is mandatory on plans that require it, whatever the spec says. */
export function withPlan(spec: SiteSpec, site: Published): SiteSpec {
  return site.plan.poweredByRequired && !spec.footer.showPoweredBy ? { ...spec, footer: { ...spec.footer, showPoweredBy: true } } : spec;
}

export function pageMetadata(site: Published, pageSlug: string): Metadata {
  const spec = site.spec;
  const page = spec.pages.find((p) => p.slug === pageSlug);
  if (!page) return { title: spec.meta.name };
  const isHome = page.slug === "";
  return {
    title: isHome && spec.meta.tagline ? `${spec.meta.name}: ${spec.meta.tagline}` : `${page.title} · ${spec.meta.name}`,
    description: page.description ?? spec.meta.description,
  };
}
