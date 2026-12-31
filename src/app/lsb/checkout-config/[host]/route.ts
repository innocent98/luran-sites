/** GET /_luran/checkout/config: may this shop show a cart? `{ enabled, checkout_url? }`. Reached only through the proxy. */
import { checkoutConfig } from "@/api/checkout-handlers";
import { hostParam } from "@/bundle/load";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ host: string }> }) {
  const host = hostParam((await ctx.params).host);
  if (!host) return Response.json({ error: { code: "shop_not_found", message: "This shop is not available." } }, { status: 404, headers: { "cache-control": "no-store" } });
  return checkoutConfig(req, host);
}
