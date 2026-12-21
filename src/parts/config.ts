/**
 * Whether this shop can take payments, from ONE place: `GET /_luran/checkout/config`, which the renderer answers from the API's
 * `GET /public/sites/{host}/checkout/config` (cached a minute per host). `{ enabled: false }` covers no keys saved, Paystack TEST keys on a
 * published site, and a currency that cannot be charged online. Only an explicit `false` hides the cart button, the drawer and the
 * "Add to cart" buttons; a failed or odd answer is "unknown" and the cart stays (the checkout's own errors still apply when it is used).
 */
export type CheckoutConfig = { enabled: boolean };
export const CONFIG_URL = "/_luran/checkout/config";

/** `{ enabled: boolean }` from the body; anything else is "unknown". */
export function readConfig(body: unknown): CheckoutConfig {
  const enabled = body && typeof body === "object" ? (body as Record<string, unknown>).enabled : undefined;
  return { enabled: enabled !== false };
}

/** Asks the renderer once. A failure of any kind (404, 5xx, offline, odd body) is "unknown", so `enabled: true`. */
export async function fetchCheckoutConfig(doFetch: typeof fetch = fetch): Promise<CheckoutConfig> {
  try {
    const r = await doFetch(CONFIG_URL, { credentials: "same-origin" });
    return r.ok ? readConfig(await r.json()) : { enabled: true };
  } catch {
    return { enabled: true };
  }
}

let memo: Promise<boolean> | null = null;
/** One request per page, shared by `<luran-checkout>` and `<luran-products>`. */
export const checkoutEnabled = (): Promise<boolean> => (memo ??= fetchCheckoutConfig().then((c) => c.enabled));
