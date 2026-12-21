import { CART_KEY, onCartChange } from "./cart";
import { whatsappNumber, openChat } from "./contact";
import { getData } from "./data";
import { el, fill, isHttps } from "./dom";
import { clampInt, clip, cartSummary, isOpenNow, oneOf, waLink, type Hours } from "./logic";

/**
 * `<luran-whatsapp message label cart>`: a wa.me link with the tenant's number (host fixed); nothing without a number.
 * The shopper's cart is added to the message ("Cart: 2 x Shirt, 1 x Cap") unless `cart="none"`, and the link follows the cart as it changes.
 */
export async function renderWhatsapp(host: HTMLElement) {
  const number = await whatsappNumber();
  const withCart = oneOf(host.getAttribute("cart"), ["auto", "none"] as const, "auto") === "auto";
  const draw = () => {
    let cart = "";
    if (withCart) {
      try {
        cart = cartSummary(localStorage.getItem(CART_KEY));
      } catch {
        /* storage blocked */
      }
    }
    const text = [clip(host.getAttribute("message"), 300), cart].filter(Boolean).join("\n");
    const link = waLink(number, text);
    if (!link) return fill(host);
    fill(host, el("a", { href: link, rel: "noopener noreferrer", target: "_blank" }, clip(host.getAttribute("label"), 40) || "Chat on WhatsApp"));
  };
  draw();
  if (withCart) onCartChange(() => host.isConnected, draw);
}

/** `<luran-chat prompt label>`: opens the Luran widget; falls back to the WhatsApp number when the widget is not on the page. */
export async function renderChat(host: HTMLElement) {
  const prompt = clip(host.getAttribute("prompt"), 300);
  const label = clip(host.getAttribute("label"), 40) || "Chat with us";
  const number = await whatsappNumber();
  const b = el("button", { type: "button" }, label);
  b.addEventListener("click", () => {
    if (openChat(prompt)) return;
    const link = waLink(number, prompt);
    if (link) window.open(link, "_blank", "noopener,noreferrer");
  });
  fill(host, b);
}

type Review = { author: string; text: string; rating: number | null; date: string | null };
/** `<luran-reviews limit layout>`: the tenant's reviews as text; nothing when there are none. */
export async function renderReviews(host: HTMLElement) {
  const limit = clampInt(host.getAttribute("limit"), 1, 12, 6);
  const layout = oneOf(host.getAttribute("layout"), ["grid", "list"] as const, "grid");
  const res = await getData<{ items: Review[] }>("reviews", { limit });
  const items = res && Array.isArray(res.items) ? res.items.slice(0, limit) : [];
  if (!items.length) return fill(host);
  host.setAttribute("data-layout", layout);
  const lis = items.map((r) => {
    const stars = typeof r.rating === "number" && r.rating >= 1 && r.rating <= 5 ? "★".repeat(Math.round(r.rating)) + "☆".repeat(5 - Math.round(r.rating)) : "";
    return el("li", { class: "lp-item" }, undefined, stars ? el("p", { class: "lp-stars", "aria-label": `${Math.round(r.rating!)} out of 5` }, stars) : null, el("p", {}, clip(r.text, 600)), el("p", { class: "lp-author" }, clip(r.author, 80)));
  });
  fill(host, el("ul", { class: "lp-list" }, undefined, ...lis));
}

/** `<luran-hours>`: the weekly hours and an open-now line, computed in the tenant's timezone. */
export async function renderHours(host: HTMLElement) {
  const res = await getData<{ hours: Hours | null }>("hours");
  const h = res?.hours;
  if (!h || !Array.isArray(h.display) || !h.display.length) return fill(host);
  const open = isOpenNow(h, new Date());
  const rows: Node[] = [];
  for (const d of h.display.slice(0, 14)) rows.push(el("dt", {}, clip(d.days, 60)), el("dd", {}, clip(d.hours, 60)));
  fill(host, open === null ? null : el("p", { class: "lp-open", "data-state": open ? "open" : "closed" }, open ? "Open now" : "Closed now"), el("dl", {}, undefined, ...rows));
}

/** `<luran-map zoom>`: a Google Maps embed for the tenant's address; nothing when there is none. The URL is built here from encoded text. */
export async function renderMap(host: HTMLElement) {
  const c = await getData<{ address: string | null }>("contact");
  const addr = clip(c?.address ?? "", 200);
  if (!addr) return fill(host);
  const zoom = clampInt(host.getAttribute("zoom"), 1, 20, 15);
  const src = `https://www.google.com/maps/?q=${encodeURIComponent(addr)}&z=${zoom}&output=embed`;
  if (!isHttps(src)) return fill(host);
  fill(host, el("iframe", { src, title: "Map", loading: "lazy", referrerpolicy: "no-referrer-when-downgrade", width: "600", height: "400" }));
}
