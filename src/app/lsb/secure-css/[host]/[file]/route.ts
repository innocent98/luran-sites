/** GET /_luran/secure.<hash>.css on a secure host: the shop's colour and font over our own rules. Reached only through the proxy. */
import { hostParam } from "@/bundle/load";
import { secureHeaders } from "@/secure/headers";
import { isSecureHost } from "@/secure/host";
import { secureCss, secureCssFile } from "@/secure/page";
import { loadSecureShop } from "@/secure/theme";

export const dynamic = "force-dynamic";

const reply = (status: number, type: string, body: string) => new Response(body, { status, headers: { ...secureHeaders(), "content-type": `${type}; charset=utf-8` } });
const notFound = () => reply(404, "text/plain", "Not found.");

export async function GET(_req: Request, ctx: { params: Promise<{ host: string; file: string }> }) {
  const { host: raw, file } = await ctx.params;
  const host = hostParam(raw);
  if (!host || !isSecureHost(host)) return notFound();
  let shop;
  try {
    shop = await loadSecureShop(host);
  } catch {
    return reply(503, "text/plain", "Try again in a minute.");
  }
  return shop && file === secureCssFile(shop.theme) ? reply(200, "text/css", secureCss(shop.theme)) : notFound();
}
