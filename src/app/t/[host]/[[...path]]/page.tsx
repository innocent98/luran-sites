import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FontAssets } from "@/blocks/font-assets";
import { SiteRenderer } from "@/blocks/site-renderer";
import { loadTenant, pageMetadata, withPlan, type TenantParams } from "../../../tenant";

// Incremental static regeneration: rendered on first request, kept for 60 s, purged on demand by
// POST /api/revalidate (tag host:<host>). Nothing in this route may read headers() or searchParams.
export const revalidate = 60;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: { params: Promise<TenantParams> }): Promise<Metadata> {
  const { site, pageSlug } = await loadTenant(params);
  return pageMetadata(site, pageSlug);
}

export default async function TenantPage({ params }: { params: Promise<TenantParams> }) {
  const { site, pageSlug } = await loadTenant(params);
  const page = site.spec.pages.find((p) => p.slug === pageSlug);
  if (!page) notFound();
  return (
    <>
      <FontAssets fonts={[site.spec.theme.fonts]} />
      <SiteRenderer spec={withPlan(site.spec, site)} pageSlug={page.slug} bound={site.bound} />
    </>
  );
}
