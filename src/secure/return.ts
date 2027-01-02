/**
 * The page Paystack sends a buyer back to on the secure address: what became of the order, as the API (which asks Paystack) says.
 * No script, so a pending order is waited for with `<meta http-equiv="refresh">`, a counted number of times. Only a paid order's
 * link back carries `?ordered=1`, which tells the shop's page to empty the cart.
 */
import { askReturn, visitor } from "@/api/checkout-handlers";
import { formatPrice } from "@/parts/logic";
import { isReference, RETURN_COPY, type OrderStatus } from "@/parts/pay";
import { esc } from "./page";
import { findShop, htmlResponse, notFound } from "./respond";
import { defaultTheme, type ShopTheme } from "./theme";

const RELOAD_SECONDS = 5;
const MAX_RELOADS = 12;
const PATH = "/_luran/checkout/return";

const UNKNOWN_TITLE = "We could not check your order just now";

type Order = { reference: string; status: OrderStatus; currency: string; amount_minor: number; items: { name: string; qty: number; line_amount_minor: number }[]; discount_minor?: number; delivery_name?: string; delivery_fee_minor?: number };

/** The lines and total of an order, as the API says them. The tracking page shows the same card. */
export function summary(order: Order): string {
  if (!order.items.length) return "";
  const money = (minor: number) => esc(formatPrice({ amount: minor / 100, currency: order.currency }, "en"));
  const row = (label: string, value: string) => `<tr><td>${label}</td><td>${value}</td></tr>`;
  const rows = [
    ...order.items.map((i) => row(`${i.qty} x ${esc(i.name)}`, money(i.line_amount_minor))),
    ...(order.discount_minor ? [row("Discount", `-${money(order.discount_minor)}`)] : []),
    // The order keeps the name of what was chosen: a zone, or pickup.
    ...(order.delivery_name ? [row(order.delivery_name.toLowerCase() === "pickup" ? "Pickup" : `Delivery: ${esc(order.delivery_name)}`, money(order.delivery_fee_minor ?? 0))] : []),
  ].join("");
  return `<div class="card"><table class="lines"><tbody>${rows}<tr class="total"><td>Order total</td><td>${money(order.amount_minor)}</td></tr></tbody></table></div>`;
}

type View = { status?: number; title: string; text: string; order?: Order; reference?: string; reload?: number; again?: boolean; retryAfter?: string };

/** `theme` null: the shop could not be loaded, so there is no address to lead back to. */
function view(theme: ShopTheme | null, v: View): Response {
  const self = v.reference ? `${PATH}?reference=${v.reference}` : "";
  const paid = v.order?.status === "paid";
  const home = theme ? `<p><a class="button" href="${esc(paid ? `${theme.home}?ordered=1` : theme.home)}">${v.order?.status === "failed" ? "Back to the shop to try again" : "Back to the shop"}</a></p>` : "";
  const body = [
    `<h1>${esc(v.title)}</h1>`,
    `<p class="notice" role="status">${esc(v.text)}</p>`,
    v.order ? summary(v.order) : "",
    v.reference ? `<p class="muted">Reference: ${esc(v.reference)}</p>` : "",
    v.again ? `<p><a href="${esc(self)}">Check again</a></p>` : "",
    home,
  ].join("\n");
  const refresh = v.reload ? { seconds: RELOAD_SECONDS, url: `${self}&n=${v.reload}` } : undefined;
  return htmlResponse(theme ?? defaultTheme(""), v.status ?? 200, { title: v.title, body, refresh }, v.retryAfter ? { "retry-after": v.retryAfter } : {});
}

export async function showReturn(req: Request, rawHost: string): Promise<Response> {
  const found = await findShop(rawHost);
  if (found === "not_found") return notFound();
  const query = new URL(req.url).searchParams;
  const reference = query.get("reference") ?? query.get("trxref"); // Paystack appends both
  const n = query.get("n") ?? "";
  const reloads = /^\d+$/.test(n) ? Math.min(MAX_RELOADS, Number(n)) : 0;
  const theme = found === "unavailable" ? null : found.shop.theme;

  const missing = () => view(theme, { status: 404, title: RETURN_COPY.missing.title, text: RETURN_COPY.missing.body });
  if (!isReference(reference)) return missing();
  /** The API cannot say right now: not an answer about the money, so ask again. */
  const unknown = (status: number, retryAfter?: string) => {
    const more = reloads < MAX_RELOADS;
    const text = more ? "This page will try again by itself. If you were charged, the shop will see your payment." : "If you were charged, the shop will see your payment. Check again in a few minutes.";
    return view(theme, { status, title: UNKNOWN_TITLE, text, reference, retryAfter, ...(more ? { reload: reloads + 1 } : { again: true }) });
  };
  if (found === "unavailable") return unknown(503);
  const who = visitor(req, found.host, "status");
  if ("stop" in who) return unknown(who.stop.status, who.stop.retryAfter);

  const reply = await askReturn(found.host, who.ip, reference);
  if (reply.status === 404) return missing();
  if (reply.status !== 200) return unknown(reply.status, reply.retryAfter);
  const order = (reply.body as { order: Order }).order;
  const waiting = order.status === "pending";
  const copy = RETURN_COPY[waiting && reloads >= MAX_RELOADS ? "timeout" : order.status];
  return view(theme, {
    title: copy.title,
    text: copy.body,
    order,
    reference: order.reference,
    ...(waiting ? (reloads < MAX_RELOADS ? { reload: reloads + 1 } : { again: true }) : {}),
  });
}
