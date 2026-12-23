/** GET /_luran/checkout/return: the page Paystack sends the buyer back to. HTML in the site's own theme; the order is asked for by the runtime, not here. */
import { readPartsManifest } from "@/bundle/parts-manifest";
import { hostParam, loadPublishedBundle } from "@/bundle/load";
import { checkoutReturnResponse } from "@/bundle/serve";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ host: string }> }) {
  const host = hostParam((await ctx.params).host);
  const site = host ? await loadPublishedBundle(host) : null;
  if (!host || !site) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  return checkoutReturnResponse(site, { parts: readPartsManifest(), host });
}
