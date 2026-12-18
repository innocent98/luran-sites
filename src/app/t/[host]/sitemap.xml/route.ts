import { loadTenant, type TenantParams } from "../../../tenant";
import { originFor } from "../../../seo";

// Same ISR lifetime and purge tag (host:<host>) as the pages.
export const revalidate = 60;
export const dynamic = "force-static";
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export async function GET(_req: Request, ctx: { params: Promise<Omit<TenantParams, "path">> }) {
  const { site } = await loadTenant(ctx.params);
  const origin = originFor(site);
  const lastmod = site.publishedAt ? `<lastmod>${esc(site.publishedAt)}</lastmod>` : "";
  const urls = site.spec.pages
    .map((p) => `<url><loc>${esc(`${origin}${p.slug ? `/${p.slug}` : "/"}`)}</loc>${lastmod}</url>`)
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`;
  return new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, s-maxage=300, stale-while-revalidate=86400" } });
}
