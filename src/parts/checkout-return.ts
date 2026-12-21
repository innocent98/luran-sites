import { clearCart } from "./cart";
import { el, fill } from "./dom";
import { clip, formatPrice } from "./logic";
import { isReference, ORDER_STATUSES, pollOrder, RETURN_COPY, type FetchResult, type OrderStatus, type ReturnOrder } from "./pay";

/** The only page this element works on. Anywhere else it draws nothing, so a tenant who typed the tag into a page gets an inert element. */
export const RETURN_PATH = "/_luran/checkout/return";

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1e13 ? v : null);

/** The renderer's answer -> a clean order, or null when it is not one. Only the fields the page shows are read. */
export function readOrder(body: unknown): ReturnOrder | null {
  const o = (body as { order?: Record<string, unknown> } | null)?.order;
  if (!o || typeof o !== "object") return null;
  const status = o.status as OrderStatus;
  const amountMinor = num(o.amount_minor);
  if (!ORDER_STATUSES.includes(status) || typeof o.reference !== "string" || !isReference(o.reference) || amountMinor === null || typeof o.currency !== "string" || !/^[A-Z]{3}$/.test(o.currency)) return null;
  const items = Array.isArray(o.items) ? o.items.slice(0, 40) : [];
  const lines: ReturnOrder["items"] = [];
  for (const i of items as Record<string, unknown>[]) {
    const line = num(i?.line_amount_minor);
    const qty = num(i?.qty);
    if (typeof i?.name === "string" && qty !== null && line !== null) lines.push({ name: clip(i.name, 120), qty, lineAmountMinor: line });
  }
  return { reference: o.reference, status, currency: o.currency, amountMinor, items: lines, paidAt: typeof o.paid_at === "string" ? clip(o.paid_at, 40) : null };
}

/** Ask the renderer (which asks the API) about one order. Network trouble and 5xx are "error" (try again); 404 is "missing". */
async function fetchOrder(reference: string): Promise<FetchResult> {
  try {
    const res = await fetch(`/_luran/checkout/status?reference=${encodeURIComponent(reference)}`, { credentials: "same-origin", cache: "no-store", referrerPolicy: "no-referrer" });
    if (res.status === 404) return { kind: "missing" };
    if (!res.ok) return { kind: "error" };
    const order = readOrder(await res.json().catch(() => null));
    return order ? { kind: "order", order } : { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

/**
 * `<luran-checkout-return>`: put in the renderer's own page at `/_luran/checkout/return?reference=...` (Paystack sends the buyer there).
 * It asks every 3 seconds for up to 2 minutes and shows the order's state; the cart is emptied only when the order is `paid`.
 * The reference stays in this page's URL: it is read here, sent only to this site's own status endpoint, and never put anywhere else.
 */
export function renderCheckoutReturn(host: HTMLElement) {
  if (location.pathname !== RETURN_PATH) return;
  const q = new URLSearchParams(location.search);
  const reference = q.get("reference") ?? q.get("trxref");
  const lang = document.documentElement.lang || "en";
  const out = el("div", { class: "lp-return", role: "status", "aria-live": "polite", "aria-atomic": "true" });
  fill(host, out);
  if (!isReference(reference)) return show("missing", null);

  let run = 0; // a newer run (the "Check again" button) makes an older one stop
  let cleared = false;
  let last: ReturnOrder | null = null; // the latest order the server described, kept for the "still waiting" screen

  function show(state: OrderStatus | "timeout" | "missing", order: ReturnOrder | null) {
    const copy = RETURN_COPY[state];
    const kids: Node[] = [el("h2", { class: "lp-return-title", "data-state": state }, copy.title), el("p", {}, copy.body)];
    if (order && order.items.length) {
      kids.push(
        el("ul", { class: "lp-return-items" }, undefined, ...order.items.map((i) => el("li", {}, `${i.qty} x ${i.name} (${formatPrice({ amount: i.lineAmountMinor / 100, currency: order.currency }, lang) ?? ""})`))),
        el("p", { class: "lp-return-total" }, `Order total: ${formatPrice({ amount: order.amountMinor / 100, currency: order.currency }, lang) ?? ""}`),
      );
    }
    if (reference && state !== "missing") kids.push(el("p", { class: "lp-return-ref" }, `Reference: ${reference}`));
    if (state === "timeout") {
      const again = el("button", { type: "button" }, "Check again");
      again.addEventListener("click", start);
      kids.push(again);
    }
    if (state === "failed" || state === "expired" || state === "missing" || state === "mismatch" || state === "paid") kids.push(el("p", {}, undefined, el("a", { href: "/", class: "lp-return-home" }, state === "failed" ? "Back to the shop to try again" : "Back to the shop")));
    fill(out, ...kids);
  }

  async function start() {
    const mine = ++run;
    show("pending", null);
    const end = await pollOrder({
      fetchOrder: () => fetchOrder(reference!),
      onUpdate: (r) => {
        if (mine !== run || r.kind !== "order") return;
        last = r.order;
        show(r.order.status, r.order);
        if (r.order.status === "paid" && !cleared) {
          cleared = true;
          clearCart(); // only a paid order empties the cart
        }
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      cancelled: () => mine !== run || !host.isConnected,
    });
    if (mine !== run) return;
    if (end === "timeout") show("timeout", last);
    else if (end === "missing") show("missing", null);
  }
  void start();
}
