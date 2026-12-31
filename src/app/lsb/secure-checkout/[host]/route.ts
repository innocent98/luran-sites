/** GET and POST /_luran/checkout on a secure host: the checkout page and its form. Reached only through the proxy. */
import { showCheckout, submitCheckout } from "@/secure/checkout";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ host: string }> };

export async function GET(req: Request, ctx: Ctx) {
  return showCheckout(req, (await ctx.params).host);
}

export async function POST(req: Request, ctx: Ctx) {
  return submitCheckout(req, (await ctx.params).host);
}
