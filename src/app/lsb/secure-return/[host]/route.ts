/** GET /_luran/checkout/return on a secure host: the page Paystack sends the buyer back to. Reached only through the proxy. */
import { showReturn } from "@/secure/return";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ host: string }> }) {
  return showReturn(req, (await ctx.params).host);
}
