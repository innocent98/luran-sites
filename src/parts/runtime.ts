import { clearOrderedCart } from "./cart";
import { renderCheckout } from "./checkout";
import { renderCheckoutReturn } from "./checkout-return";
import { injectStyles } from "./style";
import { renderForm } from "./form";
import { renderNav } from "./nav";
import { markSamples } from "./sample";
import { renderProducts } from "./products";
import { renderChat, renderHours, renderMap, renderReviews, renderWhatsapp } from "./simple";

type Render = (host: HTMLElement, uid: string) => void | Promise<void>;
const PARTS: Record<string, Render> = {
  "luran-form": renderForm,
  "luran-products": renderProducts,
  "luran-checkout": renderCheckout,
  "luran-checkout-return": renderCheckoutReturn, // the renderer's own return page only; not in the table tenants may use (the scan refuses it in a bundle)
  "luran-whatsapp": renderWhatsapp,
  "luran-chat": renderChat,
  "luran-reviews": renderReviews,
  "luran-hours": renderHours,
  "luran-map": renderMap,
  "luran-nav": renderNav,
};

let seq = 0;
function makePart(render: Render) {
  return class extends HTMLElement {
    private drawn = false;
    connectedCallback() {
      if (this.drawn) return;
      this.drawn = true;
      // A part that throws draws nothing: it must never break the tenant's page.
      Promise.resolve()
        .then(() => render(this, `lp${++seq}`))
        .catch(() => this.replaceChildren());
    }
  };
}

/** Register the elements of the plan's table 2.3 (plus the renderer's own return-page element). Any other `luran-*` tag is left as an unknown, inert element. */
export function defineParts() {
  injectStyles();
  markSamples();
  clearOrderedCart(); // before any part draws the cart
  for (const [tag, render] of Object.entries(PARTS)) if (!customElements.get(tag)) customElements.define(tag, makePart(render));
}
