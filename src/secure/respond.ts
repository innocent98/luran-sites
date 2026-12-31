/** What the secure pages' handlers share: finding the shop of a host, and answering with a page under the secure headers. Server only. */
import { hostParam } from "@/bundle/load";
import { secureHeaders } from "./headers";
import { isSecureHost } from "./host";
import { securePage } from "./page";
import { loadSecureShop, type SecureShop, type ShopTheme } from "./theme";

export function htmlResponse(theme: ShopTheme, status: number, page: Parameters<typeof securePage>[1], extra: Record<string, string> = {}): Response {
  return new Response(securePage(theme, page), { status, headers: { ...secureHeaders(), "content-type": "text/html; charset=utf-8", ...extra } });
}

export const notFound = () => new Response("Not found.", { status: 404, headers: { ...secureHeaders(), "content-type": "text/plain; charset=utf-8" } });

/** The shop of the host segment of an internal route: "not_found" for anything that is not a secure host of a site, "unavailable" when the API cannot say. */
export async function findShop(raw: string): Promise<{ host: string; shop: SecureShop } | "not_found" | "unavailable"> {
  const host = hostParam(raw);
  if (!host || !isSecureHost(host)) return "not_found";
  try {
    const shop = await loadSecureShop(host);
    return shop ? { host, shop } : "not_found";
  } catch {
    return "unavailable";
  }
}
