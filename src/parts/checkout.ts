import { fill } from "./dom";

/**
 * `<luran-checkout label>`: the cart drawer and payment belong to stream S6. Until it ships this draws nothing, and the page
 * does not carry `data-luran-checkout`, so a `cta="checkout"` product shows no button either.
 */
export function renderCheckout(host: HTMLElement) {
  fill(host);
}
