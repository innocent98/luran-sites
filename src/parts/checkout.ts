import { cartCount, chatOrderPrompt, checkoutHref, estimate, loadCart, MAX_QTY, MIN_QTY, onCartChange, removeLine, saveCart, setLineQty, type Cart, type Money } from "./cart";
import { accountAddress, checkoutAddress, checkoutEnabled } from "./config";
import { openChat, whatsappNumber } from "./contact";
import { el, fill, inPreview } from "./dom";
import { clip, formatPrice, waLink } from "./logic";
import { safeCheckoutUrl } from "./pay";

const NO_CHECKOUT = "We could not open the checkout just now. Your cart is still here. Please try again in a minute.";

/**
 * `<luran-checkout label>`: a cart button (with the item count) that opens a drawer with the cart and "Checkout".
 *
 * The cart is `localStorage["luran-cart"]` (src/parts/cart.ts). The drawer asks the buyer for NOTHING, because this page carries code
 * that AI wrote: "Checkout" only navigates to the shop's secure address (`checkout_url` of the config, checked again here) with the
 * item ids and quantities, and the buyer's details are typed there. Every string from the shopper or the catalogue goes in with
 * textContent.
 */
export async function renderCheckout(host: HTMLElement, uid: string) {
  // A shop that cannot take payments shows no cart at all (see config.ts: only an explicit "no" hides it).
  if (!(await checkoutEnabled())) return host.replaceChildren();
  const label = clip(host.getAttribute("label"), 40) || "Cart";
  const preview = inPreview();
  const account = preview ? null : await accountAddress();
  const lang = document.documentElement.lang || "en";
  const money = (m: Money | null) => (m ? formatPrice(m, lang) : null) ?? "";
  let cart: Cart = loadCart();

  // ---- the button on the page
  const count = el("span", { class: "lp-cart-count" });
  const opener = el("button", { type: "button", class: "lp-cart-btn", "aria-haspopup": "dialog", "aria-controls": `${uid}-cart` }, undefined, el("span", {}, label), count);

  // ---- the drawer
  const dialog = el("dialog", { id: `${uid}-cart`, class: "lp-drawer", "aria-labelledby": `${uid}-h` });
  const heading = el("h2", { id: `${uid}-h` }, label === "Cart" ? "Your cart" : label);
  const closeBtn = el("button", { type: "button", class: "lp-drawer-close", "aria-label": "Close the cart" }, "Close");
  const lines = el("ul", { class: "lp-cart-lines" });
  const empty = el("p", { class: "lp-cart-empty" }, "Your cart is empty.");
  const totalValue = el("strong", {});
  const total = el("p", { class: "lp-cart-total" }, undefined, el("span", {}, "Total: "), totalValue, el("span", { class: "lp-small" }, " (the shop confirms the final price when you pay)"));
  const clearBtn = el("button", { type: "button", class: "lp-link" }, "Empty the cart");
  const status = el("p", { class: "lp-msg", role: "status", "aria-live": "polite", "aria-atomic": "true" });

  const go = el("button", { type: "button", class: "lp-pay" }, "Checkout");
  const buy = el("div", { class: "lp-buy" }, undefined, el("p", { class: "lp-small" }, "You enter your details and pay on the shop's secure checkout page."), go);
  const alt = el("div", { class: "lp-alt" });
  dialog.append(el("div", { class: "lp-drawer-head" }, undefined, heading, closeBtn), empty, lines, total, clearBtn, buy, alt, status);
  // A shop with buyer sign-in: the account (past orders, saved details) is on the secure address too.
  if (account) dialog.insertBefore(el("a", { class: "lp-link", href: account }, "Your account"), status);

  // ---- drawing the cart
  const draw = () => {
    const n = cartCount(cart);
    count.textContent = n ? ` (${n})` : "";
    opener.setAttribute("aria-label", n ? `${label}, ${n} item${n === 1 ? "" : "s"}` : label);
    const has = cart.items.length > 0;
    empty.hidden = has;
    lines.hidden = !has;
    total.hidden = !has;
    clearBtn.hidden = !has;
    buy.hidden = !has;
    fill(
      lines,
      ...cart.items.map((it) => {
        const q = el("input", { type: "number", class: "lp-qty", min: String(MIN_QTY), max: String(MAX_QTY), step: "1", inputmode: "numeric", value: String(it.qty), "aria-label": `Quantity of ${it.name}` });
        // A typed quantity is clamped to 1..50 the moment it is committed; an empty or odd entry snaps back to what the cart has.
        q.addEventListener("change", () => update(setLineQty(cart, it.id, q.value === "" ? it.qty : Number(q.value))));
        const dec = el("button", { type: "button", class: "lp-step", "aria-label": `One less ${it.name}` }, "−");
        dec.disabled = it.qty <= MIN_QTY;
        dec.addEventListener("click", () => update(setLineQty(cart, it.id, it.qty - 1)));
        const inc = el("button", { type: "button", class: "lp-step", "aria-label": `One more ${it.name}` }, "+");
        inc.disabled = it.qty >= MAX_QTY;
        inc.addEventListener("click", () => update(setLineQty(cart, it.id, it.qty + 1)));
        const rm = el("button", { type: "button", class: "lp-link", "aria-label": `Remove ${it.name}` }, "Remove");
        rm.addEventListener("click", () => update(removeLine(cart, it.id)));
        return el("li", { class: "lp-cart-line", "data-id": it.id }, undefined, el("span", { class: "lp-cart-name" }, it.name), el("span", { class: "lp-cart-unit" }, money(it.price)), el("span", { class: "lp-cart-qty" }, undefined, dec, q, inc), el("span", { class: "lp-cart-sum" }, money({ amount: it.price.amount * it.qty, currency: it.price.currency })), rm);
      }),
    );
    totalValue.textContent = money(estimate(cart));
    drawAlternatives();
  };
  const update = (next: Cart) => {
    cart = next;
    saveCart(cart); // tells every other cart button, product button and WhatsApp link on the page
  };

  // ---- "order on chat" and WhatsApp: the same cart, in words
  const drawAlternatives = () => {
    if (!cart.items.length) return fill(alt);
    const widget = typeof (window as unknown as { Luran?: { open?: unknown } }).Luran?.open === "function";
    void whatsappNumber().then((num) => {
      const link = waLink(num, chatOrderPrompt(cart));
      if (!cart.items.length || (!link && !widget)) return fill(alt);
      const k: Node[] = [el("p", { class: "lp-small" }, "Prefer to order by chat?")];
      if (widget) {
        const b = el("button", { type: "button", class: "lp-alt-btn" }, "Order on chat");
        b.addEventListener("click", () => {
          if (openChat(chatOrderPrompt(cart))) return dialog.close();
          status.textContent = link ? "Chat is not ready yet. Use WhatsApp instead, or try again in a moment." : "Chat is not ready yet. Please try again in a moment.";
        });
        k.push(b);
      }
      if (link) k.push(el("a", { class: "lp-alt-btn", href: link, rel: "noopener noreferrer", target: "_blank" }, "Order on WhatsApp"));
      fill(alt, ...k);
    });
  };

  // ---- opening and closing
  const open = () => {
    status.textContent = "";
    cart = loadCart();
    draw();
    if (!dialog.open) dialog.showModal();
  };
  opener.addEventListener("click", open);
  closeBtn.addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => e.target === dialog && dialog.close()); // a click on the dimmed area
  clearBtn.addEventListener("click", () => update({ items: [] }));
  // A tenant's own "open cart" button fires `luran:open-cart`. Only the first cart on the page answers (two drawers would stack),
  // and a cart that has left the page stops listening.
  const onOpenCart = () => {
    if (!host.isConnected) return document.removeEventListener("luran:open-cart", onOpenCart);
    if (document.querySelector("luran-checkout") === host) open();
  };
  document.addEventListener("luran:open-cart", onOpenCart);

  // The drawer, a product button elsewhere on the page and another tab all share one cart.
  const alive = () => host.isConnected;
  onCartChange(alive, () => {
    cart = loadCart();
    draw();
  });
  // Coming back from the secure page with the back button restores this page as it was: show the cart as it is now.
  window.addEventListener("pageshow", (e) => {
    if (!(e as PageTransitionEvent).persisted) return;
    status.textContent = "";
    cart = loadCart();
    draw();
  });

  // ---- handing over
  go.addEventListener("click", async () => {
    status.textContent = "";
    if (preview) return void (status.textContent = "Paying is switched off while you preview the site.");
    const url = safeCheckoutUrl(await checkoutAddress());
    cart = loadCart();
    if (!cart.items.length) return draw();
    if (!url) return void (status.textContent = NO_CHECKOUT);
    window.location.assign(checkoutHref(url, cart));
  });

  fill(host, opener, dialog);
  draw();
}
