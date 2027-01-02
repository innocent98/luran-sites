/** GET and POST /_luran/account on a secure host: the buyer's orders, details, sign out and delete. Reached only through the proxy. */
import { showAccount, submitAccount } from "@/secure/account";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ host: string }> };

export async function GET(req: Request, ctx: Ctx) {
  return showAccount(req, (await ctx.params).host);
}

export async function POST(req: Request, ctx: Ctx) {
  return submitAccount(req, (await ctx.params).host);
}
