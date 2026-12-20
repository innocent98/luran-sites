/** A draft's own css and js, for a signed preview. The proxy sent the request here only with a verified preview cookie. Never publicly cached. */
import { headers } from "next/headers";
import { hostParam, loadPublishedBundle } from "@/bundle/load";
import { bridgeFileResponse } from "@/bundle/parts-serve";
import { assetResponse } from "@/bundle/serve";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ host: string; file: string }> }) {
  const { host: raw, file } = await ctx.params;
  const host = hostParam(raw);
  // Defence in depth: the proxy sets this header from the verified cookie and strips any client-supplied value.
  if (!host || !(await headers()).get("x-luran-preview-ver")) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  if (file === "preview-bridge.js") return bridgeFileResponse();
  return assetResponse(await loadPublishedBundle(host), file, host, true);
}
