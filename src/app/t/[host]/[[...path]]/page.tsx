import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { FontAssets } from "@/blocks/font-assets";
import { SiteRenderer } from "@/blocks/site-renderer";
import ReactDOM from "react-dom";
import { safeImageSrc } from "@/blocks/lib/url-guard";
import { imageSrcSet } from "@/blocks/lib/image-srcset";
import { JsonLd } from "../../../json-ld";
import { jsonLdFor } from "../../../seo";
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

export async function generateViewport({ params }: { params: Promise<TenantParams> }): Promise<Viewport> {
  const { site } = await loadTenant(params);
  return { themeColor: site.spec.theme.palette.background, colorScheme: "normal" };
}

export default async function TenantPage({ params }: { params: Promise<TenantParams> }) {
  const { site, pageSlug } = await loadTenant(params);
  const page = site.spec.pages.find((p) => p.slug === pageSlug);
  if (!page) notFound();
  // The first hero image is the likely LCP element: fetch it at high priority, in parallel with the stylesheet.
  const first = page.sections[0];
  const hero = first?.type === "hero" ? first : undefined;
  const heroSrc = safeImageSrc(hero?.image?.src);
  if (heroSrc) {
    // Must describe the <img> exactly (same srcset, same `sizes`, which the hero never sets so it is the default 100vw):
    // a preload whose candidate differs from the one the <img> picks is fetched and then wasted (Chrome warns).
    const srcSet = imageSrcSet(heroSrc);
    ReactDOM.preload(heroSrc, { as: "image", fetchPriority: "high", ...(srcSet ? { imageSrcSet: srcSet, imageSizes: "100vw" } : {}) });
  }
  return (
    <>
      <FontAssets fonts={[site.spec.theme.fonts]} />
      <JsonLd data={jsonLdFor(site, page.slug)} />
      <SiteRenderer spec={withPlan(site.spec, site)} pageSlug={page.slug} bound={site.bound} host={site.primaryHost} />
    </>
  );
}
