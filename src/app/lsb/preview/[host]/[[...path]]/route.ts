/** A signed preview of a bundle version (draft or published). Never cached. The proxy has verified the token. */
import { readPartsManifest } from "@/bundle/parts-manifest";
import { hostParam, loadPreviewBundle } from "@/bundle/load";
import { documentResponse } from "@/bundle/serve";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ host: string; path?: string[] }> }) {
  const { host: raw, path } = await ctx.params;
  const host = hostParam(raw);
  const site = host ? await loadPreviewBundle(host) : null;
  if (!host || !site) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const segments = (path ?? []).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return "%";
    }
  });
  return documentResponse(site, segments, { preview: true, parts: readPartsManifest(), host });
}
