import { cartCount, chatOrderPrompt, estimate, loadCart, MAX_QTY, MIN_QTY, onCartChange, removeLine, saveCart, setLineQty, type Cart, type Money } from "./cart";
import { checkoutEnabled } from "./config";
import { openChat, whatsappNumber } from "./contact";
import { el, fill, inPreview } from "./dom";
import { clip, formatPrice, waLink } from "./logic";
import { BUYER_FIELDS, CHECKOUT_FAILED, NETWORK_FAILED, checkoutBody, newIdempotencyKey, requestSignature, retryDelaySeconds, safePaystackUrl, serverFieldError, serverMessage, validateBuyer, type BuyerField } from "./pay";

const FIELD_LABEL: Record<BuyerField, string> = { name: "Your name", phone: "Phone number", email: "Email address", address: "Delivery address (optional)", note: "Note for the shop (optional)" };
const AUTOCOMPLETE: Record<BuyerField, string> = { name: "name", phone: "tel", email: "email", address: "street-address", note: "off" };

/**
 * `<luran-checkout label>`: a cart button (with the item count) that opens a drawer with the cart, the buyer's details and "Pay now".
 *
 * The cart is `localStorage["luran-cart"]` (src/parts/cart.ts). Paying posts the item ids and quantities and the buyer to this site's own
 * `/_luran/checkout`; the API prices the order from the catalogue and the browser is sent to Paystack ONLY if the answer is an https
 * `checkout.paystack.com` URL. Every string from the shopper, the catalogue or the server goes in with textContent.
 */
export async function renderCheckout(host: HTMLElement, uid: string) {
  // A shop that cannot take payments shows no cart at all (see config.ts: only an explicit "no" hides it).
  if (!(await checkoutEnabled())) return host.replaceChildren();
  const label = clip(host.getAttribute("label"), 40) || "Cart";
  const preview = inPreview();
  const lang = document.documentElement.lang || "en";
  const money = (m: Money | null) => (m ? formatPrice(m, lang) : null) ?? "";
  let cart: Cart = loadCart();
  let busy = false;
  let idem: { sig: string; key: string | null } | null = null;
  let closedForGood = false; // the shop cannot take payments (409): say so, stop offering to pay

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

  const errs = new Map<BuyerField, HTMLElement>();
  const rows = BUYER_FIELDS.map((f) => {
    const id = `${uid}-b-${f}`;
    const err = el("span", { class: "lp-err", id: `${id}-err` });
    errs.set(f, err);
    const common = { id, name: f, "aria-describedby": `${id}-err`, autocomplete: AUTOCOMPLETE[f] };
    const control =
      f === "address" || f === "note"
        ? el("textarea", { ...common, rows: "2", maxlength: "500" })
        : el("input", { ...common, type: f === "email" ? "email" : f === "phone" ? "tel" : "text", maxlength: f === "name" ? "120" : "200", ...(f === "phone" ? { inputmode: "tel" } : {}) });
    return el("label", { for: id }, undefined, el("span", {}, FIELD_LABEL[f]), control, err);
  });
  const pay = el("button", { type: "submit", class: "lp-pay" }, "Pay now");
  const fine = el("p", { class: "lp-small" }, "You pay the shop directly, on Paystack's secure page. We never see your card details.");
  const alt = el("div", { class: "lp-alt" });
  const form = el("form", { novalidate: true, class: "lp-buyer" }, undefined, ...rows, fine, pay);
  dialog.append(el("div", { class: "lp-drawer-head" }, undefined, heading, closeBtn), empty, lines, total, clearBtn, form, alt, status);

  const fieldInput = (f: BuyerField) => form.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${f}"]`);
  const clearErrors = () => {
    for (const e of errs.values()) e.textContent = "";
    status.textContent = "";
  };
  const showErrors = (errors: Partial<Record<BuyerField, string>>) => {
    let first = true;
    for (const f of BUYER_FIELDS) {
      const msg = errors[f];
      if (!msg) continue;
      errs.get(f)!.textContent = msg;
      if (first) fieldInput(f)?.focus();
      first = false;
    }
  };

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
    form.hidden = !has;
    pay.disabled = busy || closedForGood || !has;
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
    clearErrors();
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
  // Coming back from Paystack with the back button restores this page as it was, with "Paying..." stuck on: undo that.
  window.addEventListener("pageshow", (e) => {
    if (!(e as PageTransitionEvent).persisted) return;
    busy = false;
    status.textContent = "";
    draw();
  });

  // ---- paying
  const fail = (msg: string) => {
    busy = false;
    status.textContent = msg;
    draw();
  };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy || closedForGood) return;
    clearErrors();
    if (preview) return void (status.textContent = "Paying is switched off while you preview the site.");
    cart = loadCart();
    if (!cart.items.length) return draw();
    const typed: Partial<Record<BuyerField, string>> = {};
    for (const f of BUYER_FIELDS) typed[f] = fieldInput(f)?.value ?? "";
    const v = validateBuyer(typed);
    if (!v.ok) {
      showErrors(v.errors);
      return void (status.textContent = "Please check the highlighted fields.");
    }
    busy = true; // one click, one order: the button stays off until the answer, and for good once we leave for Paystack
    draw();
    status.textContent = "Starting your payment…";
    try {
      const payload = checkoutBody(cart, v.buyer);
      // The same cart and details keep the same key for as long as this page lives, so a double click, a retry or a back-button return
      // gets the SAME order from the API instead of a second one; any change starts a new key.
      const sig = requestSignature(payload);
      if (!idem || idem.sig !== sig) idem = { sig, key: newIdempotencyKey() };
      let waited = false;
      let rekeyed = false;
      let res: Response;
      let body: { authorization_url?: unknown; error?: { code?: unknown; details?: { fields?: Record<string, unknown> } } } | null;
      for (;;) {
        res = await fetch("/_luran/checkout", { method: "POST", headers: { "content-type": "application/json", ...(idem.key ? { "idempotency-key": idem.key } : {}) }, body: JSON.stringify(payload), credentials: "same-origin", cache: "no-store" });
        body = (await res.json().catch(() => null)) as typeof body;
        const c = typeof body?.error?.code === "string" ? body.error.code : "";
        if (res.status === 409 && c === "checkout_in_progress" && !waited) {
          // The first request is still talking to Paystack: wait as told and send the same request once more, with the same key.
          waited = true;
          await new Promise((r) => window.setTimeout(r, retryDelaySeconds(body) * 1000));
          continue;
        }
        if (res.status === 422 && (c === "idempotency_key_reused" || c === "invalid_idempotency_key") && !rekeyed) {
          rekeyed = true;
          idem = { sig, key: newIdempotencyKey() }; // a different cart under that key, or a key the API refused: start a new one
          continue;
        }
        break;
      }
      if (res.status === 201) {
        const url = safePaystackUrl(body?.authorization_url);
        if (!url) return fail(CHECKOUT_FAILED); // never navigate anywhere else
        status.textContent = "Taking you to Paystack to pay…";
        window.location.assign(url);
        return;
      }
      const code = typeof body?.error?.code === "string" ? body.error.code : "";
      if (res.status === 422 && code === "validation_failed" && body?.error?.details?.fields) {
        const errors: Partial<Record<BuyerField, string>> = {};
        for (const f of BUYER_FIELDS) {
          const c = body.error.details.fields[f];
          if (typeof c === "string") errors[f] = serverFieldError(f, c);
        }
        showErrors(errors);
        return fail("Please check the highlighted fields.");
      }
      if (res.status === 409 && (code === "payments_test_mode" || code === "payments_not_configured")) {
        closedForGood = true;
        return fail(serverMessage(body, "This shop has not connected a payment account yet, so it cannot take payments online. Please contact the shop to order."));
      }
      fail(serverMessage(body, CHECKOUT_FAILED));
    } catch {
      fail(NETWORK_FAILED);
    }
  });

  fill(host, opener, dialog);
  draw();
}
