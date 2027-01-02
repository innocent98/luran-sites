/** GET /_luran/order on a secure host: the private order tracking page the order emails link to. Reached only through the proxy. */
import { showOrder } from "@/secure/order";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ host: string }> }) {
  return showOrder(req, (await ctx.params).host);
}
