/** /_luran/site.<hash>.css|js (the version's own files), /_luran/parts.<hash>.js (a pinned runtime) and the preview bridge. */
import { hostParam, loadPublishedBundle } from "@/bundle/load";
import { partsFileResponse } from "@/bundle/parts-serve";
import { assetResponse } from "@/bundle/serve";
import { widgetInitResponse, widgetScriptResponse } from "@/bundle/widget";

export const dynamic = "force-dynamic";

const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } });

export async function GET(_req: Request, ctx: { params: Promise<{ host: string; file: string }> }) {
  const { host: raw, file } = await ctx.params;
  const host = hostParam(raw);
  if (!host) return notFound();

  // A parts runtime is shared by every site and addressed by its content hash.
  const parts = partsFileResponse(file);
  if (parts) return parts;

  // The chat widget, same origin (the CSP allows no other script source): the file, and this site's one-line init.
  if (file === "widget.js") return widgetScriptResponse();
  if (file === "widget-init.js") {
    const site = await loadPublishedBundle(host);
    return site ? widgetInitResponse(site) : notFound();
  }

  // No published bundle (a preview before the first publish, or a spec site whose draft is a bundle): remembered files only.
  return assetResponse(await loadPublishedBundle(host), file, host);
}
