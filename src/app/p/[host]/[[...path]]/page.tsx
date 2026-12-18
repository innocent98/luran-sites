import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { fetchByHostFresh, fetchVersion } from "@/api/client";
import { ALL_PAIRINGS, FontAssets } from "@/blocks/font-assets";
import { sourceMode } from "@/api/config";
import { normalizeHost } from "@/api/host";
import { PreviewBridge } from "../../../preview-bridge";
import { pageMetadata, withPlan, type Published, type TenantParams } from "../../../tenant";

// Editor preview: always dynamic, never cached. Only reached through the proxy, which has verified a signed
// preview token (or is in the local disk harness) and then sets x-luran-preview-ver itself.
export const dynamic = "force-dynamic";

async function load(params: Promise<TenantParams>): Promise<{ site: Published; pageSlug: string }> {
  const { host: rawHost, path } = await params;
  const host = normalizeHost(decodeURIComponent(rawHost));
  if (!host || host !== rawHost) notFound();
  const pageSlug = (path ?? []).map(decodeURIComponent).join("/");
  let r;
  if (sourceMode() === "disk") r = await fetchByHostFresh(host);
  else {
    const ver = (await headers()).get("x-luran-preview-ver");
    const live = await fetchByHostFresh(host); // only to learn which site this host belongs to
    // Defence in depth (the proxy already checked): never preview a suspended or unknown site.
    if (!ver || live.kind === "not_found" || live.kind === "suspended") notFound();
    r = await fetchVersion(live.siteId, ver);
    // The version must belong to the site this host resolves to.
    if (r.kind === "published" && r.siteId !== live.siteId) notFound();
  }
  if (r.kind !== "published") notFound();
  return { site: r, pageSlug };
}

export async function generateMetadata({ params }: { params: Promise<TenantParams> }): Promise<Metadata> {
  const { site, pageSlug } = await load(params);
  return { ...pageMetadata(site, pageSlug), robots: { index: false, follow: false } };
}

export default async function PreviewPage({ params }: { params: Promise<TenantParams> }) {
  const { site, pageSlug } = await load(params);
  const page = site.spec.pages.find((p) => p.slug === pageSlug);
  if (!page) notFound();
  return (
    <>
      <FontAssets fonts={ALL_PAIRINGS} />
      <PreviewBridge initialSpec={withPlan(site.spec, site)} pageSlug={page.slug} bound={site.bound} />
    </>
  );
}
