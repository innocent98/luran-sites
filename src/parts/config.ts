/**
 * Whether this shop can take payments, and where its checkout is, from ONE place: `GET /_luran/checkout/config`, which the renderer
 * answers from the API's `GET /public/sites/{host}/checkout/config` (cached a minute per host). `{ enabled: false }` covers no keys
 * saved, Paystack TEST keys on a published site, a currency that cannot be charged online and no secure address to send the buyer to.
 * Only an explicit `false` (or `true` with no address we may follow) hides the cart button, the drawer and the "Add to cart" buttons;
 * a failed or odd answer is "unknown" and the cart stays, asking again when "Checkout" is pressed.
 */
import { safeCheckoutUrl } from "./pay";

export type CheckoutConfig = { enabled: boolean; checkoutUrl: string | null };
export const CONFIG_URL = "/_luran/checkout/config";
const UNKNOWN: CheckoutConfig = { enabled: true, checkoutUrl: null };
const OFF: CheckoutConfig = { enabled: false, checkoutUrl: null };

/** `{ enabled, checkout_url }` from the body; a body that says neither yes nor no is "unknown". */
export function readConfig(body: unknown): CheckoutConfig {
  const b = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (b.enabled === false) return OFF;
  if (b.enabled !== true) return UNKNOWN;
  const checkoutUrl = safeCheckoutUrl(b.checkout_url);
  return checkoutUrl ? { enabled: true, checkoutUrl } : OFF;
}

/** Asks the renderer once. A failure of any kind (404, 5xx, offline, odd body) is "unknown". */
export async function fetchCheckoutConfig(doFetch: typeof fetch = fetch): Promise<CheckoutConfig> {
  try {
    const r = await doFetch(CONFIG_URL, { credentials: "same-origin" });
    return r.ok ? readConfig(await r.json()) : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

let memo: Promise<CheckoutConfig> | null = null;
const config = () => (memo ??= fetchCheckoutConfig());
/** One request per page, shared by `<luran-checkout>` and `<luran-products>`. */
export const checkoutEnabled = (): Promise<boolean> => config().then((c) => c.enabled);

/** Where "Checkout" goes, or null. An answer that never came is asked for again, so one network blip does not strand the cart. */
export async function checkoutAddress(): Promise<string | null> {
  let c = await config();
  if (c.enabled && !c.checkoutUrl) {
    memo = null;
    c = await config();
  }
  return c.checkoutUrl;
}
