/** /_luran/data/<kind> for a signed preview whose site is not (yet) a live bundle site. Never cached. */
import { hostParam, loadPreviewBundle } from "@/bundle/load";
import { dataResponse } from "@/bundle/serve";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ host: string; kind: string }> }) {
  const { host: raw, kind } = await ctx.params;
  const host = hostParam(raw);
  const site = host ? await loadPreviewBundle(host) : null;
  if (!site) return Response.json({ error: { code: "not_found", message: "Not available." } }, { status: 404, headers: { "cache-control": "no-store" } });
  const res = dataResponse(site, kind, new URL(req.url).searchParams);
  res.headers.set("cache-control", "private, no-store");
  return res;
}
