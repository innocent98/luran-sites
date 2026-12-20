/** A published bundle page as raw HTML (no React: the page carries no inline script). Reached only through the proxy. */
import { readPartsManifest } from "@/bundle/parts-manifest";
import { hostParam, loadPublishedBundle } from "@/bundle/load";
import { documentResponse } from "@/bundle/serve";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ host: string; path?: string[] }> }) {
  const { host: raw, path } = await ctx.params;
  const host = hostParam(raw);
  const site = host ? await loadPublishedBundle(host) : null;
  if (!host || !site) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const segments = (path ?? []).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return "%";
    }
  });
  return documentResponse(site, segments, { preview: false, parts: readPartsManifest(), host });
}
