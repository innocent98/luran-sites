import { loadTenant, type TenantParams } from "../../../tenant";
import { originFor } from "../../../seo";

export const revalidate = 60;
export const dynamic = "force-static";
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

/** A published site is indexable; unpublished / suspended hosts never reach here (the proxy answers them with noindex status pages). */
export async function GET(_req: Request, ctx: { params: Promise<Omit<TenantParams, "path">> }) {
  const { site } = await loadTenant(ctx.params);
  const body = `User-agent: *\nAllow: /\n\nSitemap: ${originFor(site)}/sitemap.xml\n`;
  return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, s-maxage=300, stale-while-revalidate=86400" } });
}
