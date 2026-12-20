/** /_luran/site.<hash>.css|js (the version's own files), /_luran/parts.<hash>.js (a pinned runtime) and the preview bridge. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { hostParam, loadPublishedBundle } from "@/bundle/load";
import { PARTS_DIR, readPartsManifest } from "@/bundle/parts-manifest";
import { assetResponse } from "@/bundle/serve";

export const dynamic = "force-dynamic";

const JS = { "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" };
const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } });

export async function GET(_req: Request, ctx: { params: Promise<{ host: string; file: string }> }) {
  const { host: raw, file } = await ctx.params;
  const host = hostParam(raw);
  if (!host) return notFound();

  // A parts runtime is shared by every site and addressed by its content hash: served for every hash this image still ships.
  const p = /^parts\.([0-9a-f]{12})\.js$/.exec(file);
  if (p) {
    if (!readPartsManifest().hashes.includes(p[1])) return notFound();
    const f = path.join(PARTS_DIR, file);
    if (!existsSync(f)) return notFound();
    return new Response(readFileSync(f), { headers: { ...JS, "cache-control": "public, max-age=31536000, immutable" } });
  }

  // No published bundle (a preview before the first publish, or a spec site whose draft is a bundle): remembered files only.
  return assetResponse(await loadPublishedBundle(host), file, host);
}
