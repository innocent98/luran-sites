import { getData } from "./data";
import { el, fill, isHttps } from "./dom";
import { clampInt, clip, formatPrice, oneOf, waLink } from "./logic";
import { openChat, whatsappNumber } from "./contact";

type Item = { id: string; name: string; description: string | null; price: { amount: number; currency: string } | null; imageUrl: string | null; category: string | null; available: boolean };

const CTA = ["whatsapp", "chat", "checkout", "none"] as const;
const LAYOUT = ["grid", "list", "carousel"] as const;

/** `<luran-products layout category limit cta>`: the tenant's offerings, every string from the API set with textContent. */
export async function renderProducts(host: HTMLElement) {
  const layout = oneOf(host.getAttribute("layout"), LAYOUT, "grid");
  const cta = oneOf(host.getAttribute("cta"), CTA, "none");
  const limit = clampInt(host.getAttribute("limit"), 1, 48, 12);
  const category = clip(host.getAttribute("category"), 60);
  const res = await getData<{ items: Item[] }>("products", { limit, ...(category ? { category } : {}) });
  const items = res && Array.isArray(res.items) ? res.items.slice(0, limit) : [];
  if (!items.length) return fill(host);
  host.setAttribute("data-layout", layout);
  const wa = cta === "whatsapp" ? await whatsappNumber() : null;
  const lang = document.documentElement.lang || "en";
  const checkout = cta === "checkout" && document.documentElement.hasAttribute("data-luran-checkout");
  const lis = items.map((o) => {
    const kids: (Node | null)[] = [];
    if (o.imageUrl && isHttps(o.imageUrl)) kids.push(el("img", { src: o.imageUrl, alt: clip(o.name, 120), loading: "lazy", referrerpolicy: "no-referrer" }));
    kids.push(el("h3", {}, clip(o.name, 120)));
    const price = formatPrice(o.price, lang);
    if (price) kids.push(el("p", { class: "lp-price" }, price));
    if (o.description) kids.push(el("p", { class: "lp-desc" }, clip(o.description, 400)));
    if (!o.available) kids.push(el("p", { class: "lp-soldout" }, "Currently unavailable"));
    else if (cta === "whatsapp") {
      const link = waLink(wa, `Hi, I'm interested in ${clip(o.name, 100)}`);
      if (link) kids.push(el("a", { class: "lp-cta", href: link, rel: "noopener noreferrer", target: "_blank" }, "Order on WhatsApp"));
    } else if (cta === "chat") {
      const b = el("button", { type: "button", class: "lp-cta" }, "Ask about this");
      b.addEventListener("click", () => openChat(`Tell me about ${clip(o.name, 100)}`));
      kids.push(b);
    } else if (checkout) {
      const b = el("button", { type: "button", class: "lp-cta", "data-id": o.id }, "Add to cart");
      b.addEventListener("click", () => document.dispatchEvent(new CustomEvent("luran:add-to-cart", { detail: { id: o.id } })));
      kids.push(b);
    }
    return el("li", { class: "lp-item", "data-id": o.id }, undefined, ...kids);
  });
  fill(host, el("ul", { class: "lp-list" }, undefined, ...lis));
}
