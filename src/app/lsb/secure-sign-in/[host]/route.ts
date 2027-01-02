/** GET and POST /_luran/sign-in on a secure host: ask for a sign-in link. Reached only through the proxy. */
import { showSignIn, submitSignIn } from "@/secure/sign-in";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ host: string }> };

export async function GET(req: Request, ctx: Ctx) {
  return showSignIn(req, (await ctx.params).host);
}

export async function POST(req: Request, ctx: Ctx) {
  return submitSignIn(req, (await ctx.params).host);
}
