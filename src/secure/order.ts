/**
 * The private order tracking page (`/_luran/order`) the order emails link to (docs/sop/site_order_tracking_page.md). Read-only: no
 * script and no form. The link carries a bearer token in `?t=`, which is swapped at once for a `__Host-` cookie, so it does not stay
 * in the address bar or the history. The token is never written into a page, an address or a log, and goes to the API in a request
 * body. The swap asks the API nothing, so a mail scanner that follows the link uses nothing up.
 */
import { askOrder, visitor } from "@/api/checkout-handlers";
import type { OrderStage, TrackedOrder } from "@/api/checkout";
import { hostParam } from "@/bundle/load";
import { secureHeaders } from "./headers";
import { isSecureHost } from "./host";
import { esc } from "./page";
import { findShop, htmlResponse, notFound } from "./respond";
import { summary } from "./return";
import { defaultTheme, type ShopTheme } from "./theme";

const PATH = "/_luran/order";
export const ORDER_COOKIE = "__Host-luran_order";
const TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url: what the API mints

const NO_COOKIE = "Open the link in your order email. If you just did, allow cookies for this page.";
const GONE = "This link is no longer valid.";
const UNKNOWN_TITLE = "We could not check your order just now";
const TRY_AGAIN = "Please try again in a minute.";

const STAGE: Record<OrderStage, { title: string; text: string }> = {
  received: { title: "Order received", text: "The shop has your order." },
  packed: { title: "Packed", text: "The shop has packed your order." },
  shipped: { title: "Shipped", text: "Your order is on its way." },
  delivered: { title: "Delivered", text: "The shop marked this order delivered." },
  cancelled: { title: "Order cancelled", text: "Cancelling does not refund you by itself. The shop handles refunds." },
};
/** A link is only sent for a paid order; this is for one that stopped being paid (a reversed charge). No stage is claimed for it. */
const NOT_PAID = { title: "Order status", text: "This order is not confirmed as paid. Contact the shop and give them the reference below." };

/** `__Host-` makes the browser require Secure, Path=/ and no Domain. A day, so the buyer can reload; the email link sets it again. */
const orderCookie = (token: string) => `${ORDER_COOKIE}=${token}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`;

function readOrderCookie(header: string | null): string | null {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at < 0 || part.slice(0, at).trim() !== ORDER_COOKIE) continue;
    const value = part.slice(at + 1).trim();
    return TOKEN.test(value) ? value : null;
  }
  return null;
}

/** The headline and line for an order. Paid with no stage yet: paid before stages existed. */
export const stageCopy = (order: Pick<TrackedOrder, "status" | "stage">) => (order.status !== "paid" ? NOT_PAID : STAGE[order.stage ?? "received"]);

export function day(iso: string | null): string {
  const at = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(at) ? "" : new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(at);
}

type View = { status: number; title: string; text: string; order?: TrackedOrder; again?: boolean; retryAfter?: string };

/** `theme` null: the shop could not be loaded, so there is no address to lead back to. */
function view(theme: ShopTheme | null, v: View): Response {
  const order = v.order;
  const paidOn = day(order?.paid_at ?? null);
  const updatedOn = order?.status === "paid" && order.stage && order.stage !== "received" ? day(order.stage_updated_at) : "";
  const dates = [paidOn && `Paid on ${paidOn}`, updatedOn && `Updated on ${updatedOn}`].filter(Boolean).join(". ");
  const body = [
    `<h1>${esc(v.title)}</h1>`,
    `<p class="notice" role="status">${esc(v.text)}</p>`,
    order ? summary(order) : "",
    order ? `<p class="muted">Reference: ${esc(order.reference)}</p>` : "",
    dates ? `<p class="muted">${esc(dates)}</p>` : "",
    v.again ? `<p><a href="${PATH}">Try again</a></p>` : "",
    theme ? `<p><a class="button" href="${esc(theme.home)}">Back to the shop</a></p>` : "",
  ].join("\n");
  return htmlResponse(theme ?? defaultTheme(""), v.status, { title: "Your order", body }, v.retryAfter ? { "retry-after": v.retryAfter } : {});
}

/** An offline shop still shows the order: the buyer paid. */
export async function showOrder(req: Request, rawHost: string): Promise<Response> {
  const host = hostParam(rawHost);
  if (!host || !isSecureHost(host)) return notFound();
  const sent = new URL(req.url).searchParams.getAll("t");
  // Before anything is asked of the API: a clean address, whatever else the link carried.
  if (sent.length === 1 && TOKEN.test(sent[0])) return new Response(null, { status: 303, headers: { ...secureHeaders(), location: PATH, "set-cookie": orderCookie(sent[0]) } });

  const found = await findShop(host);
  if (found === "not_found") return notFound();
  const theme = found === "unavailable" ? null : found.shop.theme;
  const gone = () => view(theme, { status: 404, title: "Your order", text: GONE });
  if (sent.length) return gone(); // a broken link: said so, even to a browser that holds an older good one

  const token = readOrderCookie(req.headers.get("cookie"));
  if (!token) return view(theme, { status: 200, title: "Your order", text: NO_COOKIE });
  const unknown = (status: number, retryAfter?: string) => view(theme, { status, title: UNKNOWN_TITLE, text: TRY_AGAIN, again: true, retryAfter });
  if (found === "unavailable") return unknown(503, "60");
  const who = visitor(req, found.host, "status");
  if ("stop" in who) return unknown(who.stop.status, who.stop.retryAfter);

  const reply = await askOrder(found.host, who.ip, token);
  if (reply.status === 404) return gone();
  if (reply.status !== 200) return unknown(reply.status, reply.retryAfter);
  const order = (reply.body as { order: TrackedOrder }).order;
  const copy = stageCopy(order);
  return view(theme, { status: 200, title: copy.title, text: copy.text, order });
}
