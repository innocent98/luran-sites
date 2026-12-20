/** /_luran/widget-api/widget/public/config/<tenant>: the chat widget's one API call, answered by the renderer (see src/bundle/widget.ts). GET only. */
import { hostParam, loadPublishedBundle } from "@/bundle/load";
import { widgetConfigResponse } from "@/bundle/widget";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ host: string; tenant: string }> }) {
  const { host: raw, tenant } = await ctx.params;
  const host = hostParam(raw);
  const site = host ? await loadPublishedBundle(host) : null;
  if (!site) return Response.json({ error: { code: "not_found", message: "Not found." } }, { status: 404, headers: { "cache-control": "no-store" } });
  return widgetConfigResponse(site, tenant, req.headers);
}
