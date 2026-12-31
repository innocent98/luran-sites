/**
 * POST /_luran/checkout on a public host: the checkout moved to the site's secure address (src/secure/checkout.ts), so a page with an
 * older runtime is told so. Nothing of the request is read. Reached only through the proxy, for a live bundle site.
 */
export const dynamic = "force-dynamic";

// Shown by the old runtime, clipped at 200 characters. A published version keeps its runtime, so a refresh may not be enough.
const MOVED = { error: { code: "checkout_moved", message: "This shop's checkout has moved. Refresh the page. If you still see this, contact the shop to order." } };
const HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; frame-ancestors 'none'", "x-content-type-options": "nosniff" };

export async function POST() {
  return Response.json(MOVED, { status: 410, headers: HEADERS });
}
