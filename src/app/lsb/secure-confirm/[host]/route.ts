/** GET and POST /_luran/sign-in/confirm on a secure host: the emailed link, and the button that consumes it. Reached only through the proxy. */
import { showConfirm, submitConfirm } from "@/secure/sign-in";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ host: string }> };

export async function GET(req: Request, ctx: Ctx) {
  return showConfirm(req, (await ctx.params).host);
}

export async function POST(req: Request, ctx: Ctx) {
  return submitConfirm(req, (await ctx.params).host);
}
