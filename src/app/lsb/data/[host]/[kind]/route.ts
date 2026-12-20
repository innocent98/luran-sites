/** /_luran/data/<kind>: live tenant data for the parts runtime, derived from the host (never from the request). */
import { hostParam, loadPublishedBundle } from "@/bundle/load";
import { dataResponse } from "@/bundle/serve";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ host: string; kind: string }> }) {
  const { host: raw, kind } = await ctx.params;
  const host = hostParam(raw);
  const site = host ? await loadPublishedBundle(host) : null;
  if (!site) return Response.json({ error: { code: "not_found", message: "Not available." } }, { status: 404, headers: { "cache-control": "no-store" } });
  return dataResponse(site, kind, new URL(req.url).searchParams);
}
