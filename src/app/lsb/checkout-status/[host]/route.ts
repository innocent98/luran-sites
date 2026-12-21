/** GET /_luran/checkout/status?reference=: the state of one order, for the return page. Reached only through the proxy. */
import { checkoutStatus } from "@/api/checkout-handlers";
import { hostParam } from "@/bundle/load";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ host: string }> }) {
  const host = hostParam((await ctx.params).host);
  if (!host) return Response.json({ error: { code: "shop_not_found", message: "This shop is not available." } }, { status: 404, headers: { "cache-control": "no-store" } });
  return checkoutStatus(req, host);
}
