import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PreviewBridge } from "../../../preview-bridge";
import { loadTenant, pageMetadata, type TenantParams } from "../../../tenant";

// Editor preview: always dynamic and never cached. (Signed-token trust model is added in the preview slice.)
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<TenantParams> }): Promise<Metadata> {
  const { site, pageSlug } = await loadTenant(params, true);
  return { ...pageMetadata(site, pageSlug), robots: { index: false, follow: false } };
}

export default async function PreviewPage({ params }: { params: Promise<TenantParams> }) {
  const { site, pageSlug } = await loadTenant(params, true);
  const page = site.spec.pages.find((p) => p.slug === pageSlug);
  if (!page) notFound();
  return <PreviewBridge initialSpec={site.spec} pageSlug={page.slug} />;
}
