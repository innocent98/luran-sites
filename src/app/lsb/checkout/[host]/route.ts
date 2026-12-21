/** POST /_luran/checkout: the cart and the buyer in, a Paystack URL out. Reached only through the proxy, which derives the host. */
import { createCheckout } from "@/api/checkout-handlers";
import { hostParam } from "@/bundle/load";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ host: string }> }) {
  const host = hostParam((await ctx.params).host);
  if (!host) return Response.json({ error: { code: "shop_not_found", message: "This shop is not available." } }, { status: 404, headers: { "cache-control": "no-store" } });
  return createCheckout(req, host);
}
