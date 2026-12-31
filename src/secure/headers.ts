/**
 * Every answer of the secure address carries these. Fixed strings on purpose: no environment variable, no tenant value and no
 * preview setting can add a source. There is no script-src, so `default-src 'none'` means NOTHING runs; there is no
 * 'unsafe-inline', so the only styling is our own stylesheet.
 */
const CSP = [
  "default-src 'none'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "img-src https://res.cloudinary.com https://images.unsplash.com https://cdn.pixabay.com",
  // The browser applies form-action to the redirect after a post too: Paystack is where checkout sends the buyer.
  "form-action 'self' https://checkout.paystack.com",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

export function secureHeaders(): Record<string, string> {
  return {
    "content-security-policy": CSP,
    "cross-origin-opener-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex",
  };
}
