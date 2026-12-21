/**
 * Whether this shop can take payments, from ONE place. The backend is adding a public flag for it (stream S6a); until the renderer serves
 * that flag the answer is "unknown", and unknown means the cart stays (a working cart must not vanish because a flag is not there yet).
 * Only an explicit `false` hides the cart button, the drawer and the "Add to cart" buttons.
 *
 * When the flag's real shape arrives, change `CONFIG_URL` and `readConfig` below; nothing else in the parts knows where it comes from.
 */
export type CheckoutConfig = { enabled: boolean };
export const CONFIG_URL = "/_luran/data/checkout-config";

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
