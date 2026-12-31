# SOP: the checkout part (stream S6b, T6)

**What shipped (2026-12-21, branch `feature/site-checkout-part`):** a buyer on a published bundle site can put offerings in a cart, give their details, and pay the shop on Paystack's hosted page, then land on a return page that shows the order's state. `<luran-checkout>` (cart button and drawer), the cart buttons of `<luran-products cta="checkout">`, a live cart summary in `<luran-whatsapp>`, "order on chat", two renderer routes (`POST /_luran/checkout`, `GET /_luran/checkout/status`) and the return page `/_luran/checkout/return`. PR: see the branch (to `main`).

> **NOT VERIFIED LIVE: the Paystack round trip.** The backend payments PR (luranai-api #309) is not merged and no Paystack TEST keys exist yet. Everything here was proven against a **mock of the API** shaped like the backend's `docs/fe-integration-guide-site-payments.md`, with Paystack's own host intercepted by the browser. Nobody has yet paid through a real `checkout.paystack.com` page and come back to the return page. The owner supplies TEST keys later; the steps are under "Operate". No real key is anywhere in this repo.

> **UPDATE 2026-12-31: the checkout moved to the secure address** (branch `feature/site-secure-checkout`; section "The cart hands over" below). The drawer no longer asks for buyer details or posts anything. Where an older row below describes the buyer form, the browser's `Idempotency-Key` or `POST /_luran/checkout` on a public host, the new section wins.

## Why
Tenants take real payments with their OWN Paystack keys (design 5.6): Luran prices the cart from the catalogue, starts the payment, confirms it with Paystack, and never holds funds. The renderer is the only thing a buyer's browser talks to. It must (a) keep a cart, (b) never let the browser decide a price, a tenant or a destination, (c) send the buyer to Paystack and nowhere else, (d) show the truth about the order when they come back, (e) do all of it under the pinned CSP (`connect-src 'self'`, `form-action 'self'`, `script-src 'self'`) without loosening it.

## How (decisions and what was rejected)
| Decision | Why | Rejected |
|---|---|---|
| The cart is `localStorage["luran-cart"]` (`{v:1, items:[{id,name,qty,price}]}`), the only storage key tenant code may use. Everything read back is re-validated (`parseCart`): unknown fields dropped, duplicates merged, qty clamped 1..50, at most 40 lines, one currency, bad ids and prices dropped. The price in it is display only | the shopper can edit it; the server prices the order | trusting the stored value; a second key for buyer details |
| Buyer details live in the form only, never in storage | no PII at rest in the browser; a reload asks again | remembering the buyer |
| The drawer is a native `<dialog>` opened with `showModal()` | top layer: it escapes the tenant's `overflow`/`transform`/z-index, and focus trap, Esc and focus return come from the browser. Light DOM, defaults in `:where()` like the other parts, so tenant css wins | a fixed `div` we position ourselves; shadow DOM |
| `cta="checkout"` shows "Add to cart" only on a page that has a `<luran-checkout>`, and only for offerings with a firm price that are available. The old `<html data-luran-checkout>` switch is gone | a cart nobody can open is useless; the stub's attribute had no writer | keeping an attribute nothing sets |
| Pay posts `{items:[{offering_id, qty}], buyer}` to the same-origin `/_luran/checkout`; no price, total, currency or tenant leaves the browser | the API prices from the catalogue (design 5.6, Review Focus 3) | sending line prices "for display" |
| The renderer route takes the tenant from the **Host header** (the proxy passes the normalised host; nothing in the body, query or other headers is read for it), accepts only a **live bundle site**, is same-origin and JSON only, at most 16 KiB, takes the visitor's IP only from `RENDERER_CLIENT_IP_HEADER` (like forms), has a per-visitor limit (10 a minute create, 60 status; in memory, the API's own 6 a minute is the authority), and forwards only the documented fields with the renderer key server to server | same trust boundary as forms (`src/api/forms.ts`), reused | a second IP rule; forwarding the body as is |
| Every answer from the API passes `mapCheckoutCreate` / `mapCheckoutReturn`: only documented codes, the guide's plain messages (for `offering_unavailable` only the item NAME is taken from the API's "<name> is not available right now." sentence and our own sentence is rebuilt around it), field errors reduced to known fields and codes, anything else is `502` "try again". The 201 body is rebuilt as `{authorization_url, reference}` | a stack trace or another shop's data can never reach a buyer | passing the API's body through |
| **The browser is sent to `authorization_url` only if it is `https://checkout.paystack.com/...`**: https, exact host, no credentials, no port. Checked in the route (a bad one becomes a 502) **and again** in the browser before `location.assign` | the redirect is the most dangerous thing the part does; neither side trusts the other | checking once |
| The same-origin check (`sameOrigin`, shared with forms) compares the **scheme and port too**: on a real host the Origin must be `https://<host>` on the default port; only development hosts (`localhost`, `*.localhost`, `*.test`, `127.0.0.1`) may use http and a port | a page on `http://` or another port is another origin (Opus review of PR #25) | comparing the host only |
| `luran:open-cart` is answered by the first `<luran-checkout>` on the page only, and a cart that left the page removes its listener | two drawers must not stack; no leak | every cart answering |
| Whether a shop can take payments comes from ONE function, `fetchCheckoutConfig()` in `src/parts/config.ts`: `GET /_luran/checkout/config` -> `{ enabled }`. The renderer route (`checkoutConfig`, `src/api/checkout-handlers.ts`) asks the API's `GET /public/sites/{host}/checkout/config` with the renderer key, keeps only `enabled` (the API's `currency` and `mode_ok` are dropped), and caches a clean answer **60 s per host** in memory (errors are never cached; bounded to 1000 hosts). The answer carries `Cache-Control: public, max-age=60` (errors stay `no-store`): it is the same for every visitor of a host, and a `no-store` answer made the QA worker wait forever (below). `enabled:false` covers no keys, Paystack TEST keys on a published site and a currency that cannot be charged online. Only an explicit `false` hides the cart button, the drawer and "Add to cart" (products then show no button); a failed or odd answer is "unknown" and the cart stays, because the checkout's own errors still protect the buyer | the API's guide 4a: "hide unless enabled" for the renderer, a working cart must not vanish on a network blip | hiding on any failure; asking the API on every page view (30 a minute limit) |
| `Idempotency-Key`: the part makes one `crypto.randomUUID()` per request signature (the cart's ids and quantities **and** the buyer's details, because the API compares only the cart and would otherwise replay the first order with the old details) and keeps it while the page lives, so a double click, a retry or a return by the back button gets the SAME order (`201`, same body). The renderer forwards it only if it matches the API's alphabet (8 to 100 of `A-Za-z0-9-_.:`), else drops it. `409 checkout_in_progress`: the part waits the given seconds (1 to 10) and sends the same request once more with the same key. `422 idempotency_key_reused` / `invalid_idempotency_key`: a new key and one resend. Never a third try; the buyer then sees a plain message | guide 4a; no second order from one cart | a key per click (no protection); retrying forever |
| One click, one order: the Pay button is off from the click until an error comes back, and stays off once the browser is leaving; a `pageshow` from the back-forward cache re-enables it | the API has no idempotency key yet; a double click would make two orders | relying on the server |
| The return page is built by the renderer in the site's own theme (header, footer, css) around `<luran-checkout-return>`; the order is asked for by the runtime, never put in the HTML; it loads the **current** runtime (an older pinned one has no such element); `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store`, `X-Robots-Tag: noindex, nofollow`, the pinned CSP unchanged; the proxy does not pass the query (the reference) to the internal route | the reference is in the URL and must not travel on (guide, SOP of the API) | a Next page (inline scripts); the pinned runtime |
| Polling: every 3 s for at most 2 minutes (41 asks, 0 s to 120 s), stops on `paid`, `failed`, `expired`, `mismatch`, on an unknown order, and when the page is gone; a failed call is retried, not final. After 2 minutes: "still waiting" copy, the reference and a "Check again" button. The cart is emptied **only** on `paid`. `mismatch` never says "paid" | the guide's state machine, with the lead's 2-minute stop | polling forever; the guide's second 10-second phase (replaced by the button) |
| "Order on chat" opens the widget with `Luran.open({prompt})` and the cart in words ("Hi, I'd like to order: 2 x Shirt, 1 x Cap", at most 300 characters); if the widget is not ready it offers WhatsApp (`wa.me`, same text). No orders-table write | design 5.6 and the brief | writing an order from chat |
| `<luran-whatsapp>` adds the cart summary and now follows the cart live; `cart="none"` leaves it out. Default stays "with the cart" (that is what it did before) | the plan says "optional cart summary" | making the summary opt-in and breaking existing pages |
| All dynamic text goes in through `textContent`; attributes through the allow-list in `src/parts/dom.ts` (a few ARIA attributes and `rows`/`step` were added). The markup-parsing guard test still passes over the new files | an offering named `<img src=x onerror=...>` is text | a sanitiser |
| No buyer data, reference or key is ever logged: the only log lines are `checkout: create answered <status>` and `checkout: refusing (<reason naming a header>)` | PII | logging request ids "for support" |

## What's involved
| Path | Change |
|---|---|
| `src/parts/cart.ts` (new) | cart rules, storage, change events, `addToCart` |
| `src/parts/pay.ts` (new) | buyer validation, `safePaystackUrl`, `isReference`, request body, return copy, `pollOrder` |
| `src/parts/checkout.ts` | `<luran-checkout>`: button, drawer, form, pay, redirect |
| `src/parts/checkout-return.ts` (new) | `<luran-checkout-return>`: the return page's element (does nothing off `/_luran/checkout/return`) |
| `src/parts/config.ts` (new) | `fetchCheckoutConfig()`, the one place that knows how a shop's payment flag is read |
| `src/parts/{products,simple,runtime,style,dom}.ts` | cart buttons, WhatsApp cart, registration, styles, attribute allow-list |
| `src/api/checkout.ts`, `checkout-handlers.ts`, `rate-limit.ts` (new) | request cleaning, answer mapping, the two server calls, limiter |
| `src/app/lsb/{checkout,checkout-status,checkout-return}/[host]/route.ts` (new) | thin route handlers behind the proxy |
| `src/proxy.ts` | `POST /_luran/checkout`, `GET /_luran/checkout/status`, `GET /_luran/checkout/return` (methods pinned, live bundle sites only) |
| `src/bundle/{assemble,serve}.ts`, `src/api/security-headers.ts` | `assembleCheckoutReturn`, `checkoutReturnResponse`, `checkoutReturnHeaders` |
| `src/api/mock-server.ts` | checkout and return endpoints of the mock API, shaped like the backend guide, with controls |
| `public/parts/parts.74966c6664c9.js`, `manifest.json` | the new runtime; the three older hashes stay (pinning) |
| `scripts/checkout-evidence.ts`, `scripts/checkout-captures.ts`, `docs/evidence/site-checkout-part/` | screenshots (360 and 1280) and real HTTP captures, redone 2026-12-31 for the secure address |

## FE / Backend integration

### The contract the renderer uses (backend `docs/fe-integration-guide-site-payments.md`, branch `feature/site-payments-backend`)
| Call | Headers | Body | Answers used |
|---|---|---|---|
| `POST {API}/public/sites/{host}/checkout` | `X-Renderer-Key`, `X-Luran-Client-Ip` (the visitor's IP, validated), `Content-Type: application/json` | `{items:[{offering_id, qty}], buyer:{name, phone, email, address?, note?}}` | `201 {authorization_url, reference}`; `422` `invalid_quantity` `unknown_offering` `offering_unavailable` `not_purchasable` `mixed_currency` `currency_not_supported` `empty_cart` `too_many_items` `order_too_large` `validation_failed` (`details.fields`); `409` `payments_test_mode` `payments_not_configured`; `404` `site_not_found`; `429` `rate_limited` `checkout_busy`; `502` `payment_provider_error`; `503` `payments_unavailable`; `413`. Anything else becomes the generic 502 |
| `GET {API}/public/sites/{host}/checkout/return?reference=` | same two headers | none | `200 {order:{reference,status,currency,amount_minor,items[],buyer_name,created_at,paid_at}}`; `404 order_not_found`; `429`. The renderer **drops `buyer_name`** and every other field the page does not show |

`{host}` is the Host header the buyer is on (platform subdomain or custom domain), as the backend expects.

### What the renderer exposes to the browser (before the secure address; today's captures: `docs/evidence/site-checkout-part/http-captures.json`, from `next dev` against the mock API)
| Call | Success | Errors the browser handles |
|---|---|---|
| `POST /_luran/checkout` | `201 {"authorization_url":"https://checkout.paystack.com/<id>","reference":"lo-<32 hex>"}` | `422 validation_failed` with `details.fields`; `422` with `invalid_quantity` `unknown_offering` `offering_unavailable` `mixed_currency` `currency_not_supported` `empty_cart` `too_many_items` `order_too_large` `not_purchasable` `invalid_cart`; `409 payments_test_mode`/`payments_not_configured`; `409 checkout_in_progress` with `Retry-After` (1 to 10) and `details.retryAfterSeconds`; `422 idempotency_key_reused`/`invalid_idempotency_key`; `404 shop_not_found`; `429 rate_limited`/`checkout_busy` with `Retry-After`; `502 payment_provider_error`/`checkout_unavailable`; `503`; `403`, `415`, `413`, `405`. All `{"error":{"code","message"[,"details"]}}`, `Cache-Control: no-store` |
| `GET /_luran/checkout/config` | `200 {"enabled":true}` or `{"enabled":false}` (nothing else), `no-store` | `404 shop_not_found`; `429 rate_limited` (60 a minute per visitor); `502 config_unavailable`; `503` |
| `GET /_luran/checkout/status?reference=lo-...` | `200 {"order":{reference,status,currency,amount_minor,items:[{name,qty,unit_amount_minor,line_amount_minor}],paid_at}}` | `404 order_not_found` (unknown, malformed and another shop's reference look the same); `429`; `502 status_unavailable`; `503` |
| `GET /_luran/checkout/return?reference=&trxref=` | the HTML page (200) | `404` for a site that is not a live bundle site |

### Attributes the BACKEND scan must allow (S1 `html_rules`, the luran-part allowlist). The backend is not touched by this PR.
| Element | Attributes (exact names) | Values | Change |
|---|---|---|---|
| `luran-checkout` | `label` | text, at most 40 characters | already in plan 2.3; confirm it is allowed |
| `luran-products` | `layout`, `category`, `limit`, `cta` | `cta` = `whatsapp` \| `chat` \| `checkout` \| `none` | unchanged; `checkout` now works |
| `luran-whatsapp` | `message`, `label`, **`cart`** | `cart` = `auto` (default) \| `none` | **add `cart`** |
| `luran-checkout-return` | none | | **must NOT be allowed** in tenant bundles (it is the renderer's own element; it does nothing off its own page, but the scan should still refuse it, which "unknown luran element" already does) |

Also for the JS scan: tenant code may use `localStorage` key `luran-cart` only (unchanged). Two page events exist that tenant JS may use and that need no allowance: `document.dispatchEvent(new Event("luran:open-cart"))` opens the cart drawer (a tenant's own "open cart" button), and `luran:cart` fires after any cart change. Tenant code must not `fetch` `/_luran/checkout` (the scan already refuses `fetch(` to anything but a relative `/_luran/` path; consider also refusing this one: the part is the only caller that should reach it). The design prompt should say: put `<luran-checkout>` once in the header and `cta="checkout"` on the products part; never build a cart or a payment form by hand.

### Anything the backend must change or confirm
1. **Done by S6a (PR #309): the payments flag** `GET /public/sites/{host}/checkout/config`; the renderer now serves it as `/_luran/checkout/config` (above). Not yet verified against the real backend.
2. **`authorization_url` host.** The renderer accepts only `https://checkout.paystack.com/...`. Confirm that is what real Paystack returns (the guide marks it "real shape pending").
3. **`callback_url`** must be `https://<host>/_luran/checkout/return` on the host the buyer used (the guide says it is). The return page reads `reference` first, then `trxref`.
4. **Done by S6a (PR #309): `Idempotency-Key`** on `POST checkout`, used as the guide says (above). Not yet verified against the real backend.
5. The renderer sends `X-Luran-Client-Ip` from `RENDERER_CLIENT_IP_HEADER` exactly like forms; production needs that variable set (it already does for forms).
6. The mock treats `{host}` as `<slug>.<domain>`; the real endpoint resolves any mapped host (custom domains too). Not exercised here.

## Verification
| What | How | Result |
|---|---|---|
| Cart rules: qty clamps 1..50, 40-line cap, one currency, edited storage, merge of duplicates | `src/parts/cart.test.ts` (Node) | pass |
| Buyer validation, **redirect URL validation** (http, other hosts, look-alikes, user-info, ports, `javascript:`, `data:`, relative, trailing dot), reference alphabet, polling (3 s, 2 min, stops on every final state, retries errors) on a fake clock | `src/parts/pay.test.ts` | pass |
| Answer mapping, tenant from host, spec/unpublished/unknown host refused, forged IP header, same-origin, size, per-visitor limit, **no buyer field, reference or key in any log or response** | `src/api/checkout.test.ts` (handlers against the mock API) | pass |
| Proxy routing, methods, internal prefixes unreachable, the query kept for status and dropped for the page | `src/proxy-checkout.test.ts` | pass |
| Return page: current runtime, headers, noindex, no inline script, no widget | `src/bundle/checkout-return.test.ts` | pass |
| In Chromium under the **exact** bundle CSP: add to cart, drawer, quantity, buyer form, the exact request body (no price), redirect to Paystack with **zero CSP violations and zero requests outside the origin except that navigation**; HTML names as text; empty/damaged cart; quantity clamps; 40-line cap; currency refusal; WhatsApp follows the cart; order on chat; every error shown as plain text; redirect rejections; double click; preview sends nothing; return states `pending→paid`, `failed`, `expired`, `mismatch`, 2-minute stop and "Check again", unknown/missing/odd reference, retry after errors, reference never leaves the origin | `src/parts/checkout.browser.test.ts` (polling on the browser's fake clock) and `src/parts/parts.browser.test.ts` | pass |
| Through `next dev` + the mock API: the real routes, headers and pages (redone 2026-12-31) | `docs/evidence/site-checkout-part/http-captures.json`; screenshots at 360 and 1280 (`shop-cart-button-*`, `drawer-*`, `secure-checkout-*`, `secure-errors-*`, `secure-return-{pending,paid,failed,expired,mismatch,missing}-*`); `run-notes.txt` (no CSP violation, no script on the secure address, Paystack never contacted, the way back empties the cart) | pass |
| Existing CSP, headers and pinning tests | `src/api/security-headers.test.ts`, `src/bundle/{serve,assemble,parts-serve}.test.ts`, `src/proxy-bundle.test.ts`, `src/parts/{guard,logic}.test.ts`: unchanged and passing | pass |
| **A real payment through Paystack TEST mode, the real `authorization_url`, the redirect back, the real return states** | not possible without the backend merge and TEST keys | **NOT VERIFIED LIVE** |
| The renderer against the real backend (real error bodies, real `Retry-After`, real `X-Luran-Client-Ip` handling) | the backend PR is not merged | **NOT VERIFIED LIVE** (the mock follows the guide, which itself says some shapes are pending real captures) |
| `GET checkout/config`, `Idempotency-Key`, replay, `409 checkout_in_progress`, `422 idempotency_key_reused`: handler tests against the mock (shaped like guide 4a, captures `60` to `67`) and browser tests (one key per request, the wait and single resend, the new key). **No live capture through `next dev` was re-taken for these, and none against the real backend** | pass (mock) / **NOT VERIFIED LIVE** |
| Safari/Firefox (`<dialog>`, constructed stylesheets), real phones | Chromium only | not verified |
| Custom domains | host handling is generic, never exercised with one | not verified |

## The cart hands over (2026-12-31, shop slice A, tasks A2 to A4)
**Why.** A published page carries AI-written code, so it must never see a buyer's details. Buyers now type them on the site's secure address (`src/secure/`), which has no script.

| Piece | What it does |
|---|---|
| Drawer (`src/parts/checkout.ts`) | the cart and a **Checkout** button. No form, no request to this site. The button navigates to `checkout_url?items=<id>:<qty>,...` (`checkoutHref`, `src/parts/cart.ts`) |
| `checkout_url` | from the API's `checkout/config`. Followed only if it is exactly `https://<host whose first label is secure or ends --secure>/_luran/checkout` (`safeCheckoutUrl`, `src/parts/pay.ts`), checked in the config route and again in the browser |
| `GET /_luran/checkout/config` | `{"enabled":true,"checkout_url":"..."}` or `{"enabled":false}`. Enabled with no usable address is `false` (logged, without values) |
| No answer about the address | the cart stays; Checkout asks again and, without an address, says so and goes nowhere |
| `?ordered=1` | the parts runtime empties the cart before any part draws, then removes the mark from the address |
| `POST /_luran/checkout` on a public host | `410 {"error":{"code":"checkout_moved","message":"This shop's checkout has moved. Refresh the page. If you still see this, contact the shop to order."}}`; the body is not read |
| "from" prices and `on_request` availability | the public data carries only `price` (null when "on request") and `available`, so a "from" item still shows "Add to cart"; the API refuses it at Pay with `not_purchasable`. Unchanged contract |

**A domain that starts with `secure`.** `secure.com.ng` is an ordinary website. When the secure-host lookup answers the API's 404 for a `secure.` name, the proxy handles it as any public host. A `--secure` label never does. If the lookup cannot answer and nothing is cached, a `secure.` name gets a 503.

**Verified** against the mock API only: `checkout.browser.test.ts` (Chromium, exact bundle CSP, every outside host stopped), `cart`/`config`/`pay`/`checkout` unit tests, `secure/*.test.ts`, `proxy*.test.ts`. **Not verified:** the renderer and the real API together (the API side alone was captured from the real app, API repo).

**Operate / roll back.** Runtime `parts.71cf05df10ef.js`. A published version keeps the runtime it was published with, so it still shows the old form and gets the 410 (which says to contact the shop if a refresh does not help): republish staging sites after deploying. Deploy with the API that returns `checkout_url`, or carts on newly published versions disappear.

**Proof (A5).** `deploy/edge-rehearsal.sh` step 1c sends the platform secure host through the real nginx files to the image (checkout page 200 with its headers, `/` to the shop, tenant paths 404); it first runs in CI (no Docker where it was written; the same checks passed against `next dev` + the rehearsal mock). The evidence scripts and folder were redone, not removed: they are the only browser proof of the buyer's whole way. What the server owner does: `docs/runbook/custom-domains-edge.md`, section 7. The API side (real app, real captures): the API repo's `docs/sop/site_secure_checkout.md`.

## Security review fixes (2026-12-31)
| Finding | What changed |
|---|---|
| I2: the buyer could pay a total they were not shown (**how it is checked changed**, see "Delivery, pickup and discount codes") | The form carries the shown `total` (minor units) and `currency`, hidden. At Pay they are only COMPARED with the catalogue's sum: any difference renders the form again (409) with the new total and calls nothing. Otherwise the API gets `expected_total_minor` and `expected_currency` (the renderer's own sum and money), both also in the order key, so a new price is a new order |
| I2, the cache window (**superseded**: totals now come from the quote, and the cache drop is gone) | The API's `409 price_changed` drops the site's cached catalogue (`revalidateTag("host:<public host>")`), reads it fresh and shows the new total. If no newer total can be had, the buyer is told to wait a minute and press Pay now again |
| M5: busy retries used up the 6 a minute | Two waits of 3 s and 7 s (or the API's `Retry-After` when longer) instead of three of 2 s: a double click costs 4 tries at most |
| M6: internal paths' 404 on a secure host had no secure headers | `src/proxy.ts` refuses `/t`, `/p`, `/f`, `/lsb` after the secure branch; public and renderer hosts answer as before |
| The 410 told a pinned page only to refresh | It now also says to contact the shop (under the 200 characters the part shows) |

**Verified**: `secure/*.test.ts`, `api/checkout.test.ts`, `proxy*.test.ts` against the mock API, and one run through `next dev` + the mock: a cached old price, `price_changed`, the new total, the cache dropped, then paid. **Not verified** against the real API. **Deploy** with the API that accepts `expected_total_minor` and `expected_currency`.

## Delivery, pickup and discount codes (2026-12-31, shop slice B, renderer)
**What shipped** (branch `feature/site-shop-delivery`, stacked on `feature/site-secure-checkout`): the secure checkout page offers the shop's delivery zones and pickup, takes a discount code, and shows the API's figures. The return page shows the discount and delivery of an order. Still no script on the secure address.

**Why.** Shops charge for delivery and run codes. A total that depends on choices cannot be worked out from the catalogue, so the renderer no longer works out any total at all.

| Decision | Why |
|---|---|
| Every figure (unit, line, items, discount, delivery, total) is `POST {API}/public/sites/{host}/checkout/quote`'s. The catalogue is read only to refuse a cart that cannot be sold | one source of truth for money |
| At most **one quote per page drawn**; a payment that goes through (303) asks none | the API allows 30 a minute per visitor. The renderer's own first gate is 40 (`rate-limit.ts`) |
| Pay does **not** quote first. It sends the posted total and currency as `expected_total_minor` / `expected_currency`; the API refuses a different one (`price_changed`), and the page is drawn again from a new quote (409). A missing or misshapen posted total is never sent | the comparison is made where the order is made. A quote before Pay would, after a double click, report a single-use code as used (by the buyer's own waiting order) and lose the replay |
| "Update total" is `name=action value=update formnovalidate`, the **first** submit button of the form | Enter in any field updates and never pays |
| Update total passes the same origin and token checks as Pay, keeps what was typed and the order key | |
| The order key covers items, buyer, delivery, code, currency and total | two choices of the same price are two orders |
| `409 checkout_in_progress` after the two waits draws **no quote**: a page with the same order in hidden fields and a Pay button | same key, so the API answers with the same payment |
| No quote (429, 5xx, unreachable, odd shape): the form keeps what was typed, shows only "Update total", **no Pay button** | nobody pays a total that is not on the page |
| What cannot be a code (`^[A-Z0-9-]{3,24}$` after trim and upper-case) is never sent; the field says it is not valid | |
| A shop with no zones and no pickup shows no delivery section; the code field and "Update total" are always there | |
| Nothing is pre-selected; until a choice is made the last row reads "Total before delivery". The radios are `required` | |
| With zones, the address field reads "Delivery address (needed for delivery)"; a zone order without one is refused by the API (`validation_failed`, `address: required`): "Enter the address to deliver to." | without JavaScript the field cannot become required when a zone is picked, and pickup needs none |
| A quoted total of 0 draws no Pay button, with the `order_too_small` words; not while a zone with a fee is still to be chosen | the API refuses it every time |

| New refusal | The buyer reads |
|---|---|
| `delivery_required` | Choose delivery or pickup, check the total, then pay. |
| `unknown_delivery` | That delivery choice is no longer offered. Choose another, check the total, then pay. |
| `invalid_discount_code` | That code is not valid or has ended. Remove it or try another, then pay. |
| `order_too_small` | This order is too small to pay for online. Add an item, or contact the shop. |
| `delivery_unavailable` (409) | This shop's delivery prices need updating. Please contact the shop to order. (one message, no form) |
| quote failed | We could not work out your total just now. Please try again in a minute. |

**What's involved.** `src/secure/checkout.ts` (the page), `src/api/checkout.ts` (`mapCheckoutQuote`, new codes and return fields), `src/api/checkout-handlers.ts` (`sendQuote`), `src/api/rate-limit.ts`, `src/secure/{page,return}.ts`, `src/secure/theme.ts` (the cache drop, `freshOfferings`, removed), `src/api/mock-server.ts` (the quote, `POST /__mock/shop`). No runtime (`src/parts`) change, so no new parts hash.

**Verified** against the mock API only: `src/secure/checkout-delivery.test.ts` (new), `secure/*.test.ts`, `api/checkout.test.ts`, `proxy*.test.ts`; typecheck and eslint; one hand-run in headless Chromium at 360px (required radios, Enter updates, changed choice 409 then paid). **Not verified:** the real API (built in parallel), the edge rehearsal (first run is CI). The screenshots and captures in `docs/evidence/site-checkout-part/` predate this and show the old page.

**Operate / roll back.** Deploy **with or after** the API that has `checkout/quote`: without it the checkout page has no total and no Pay button. Opening the page now needs the visitor's address (`RENDERER_CLIENT_IP_HEADER`, already required for Pay). Email is required (it already was here). Roll back by reverting; the API's new fields are optional to an older renderer only for a shop with no zones and no pickup.

**Follow-ups.**
- When the shop's zones are out of date the quote may list none. If pickup is also off, the page cannot tell this from a shop with no delivery: it shows the items total and Pay, and Pay is answered `delivery_unavailable`. A flag in the quote would let the page say so at once.
- A code's uses include orders waiting to be paid, the buyer's own too: after an unknown outcome, or "back" from Paystack and "Update total", a code near its limit reads as not valid.
- A quote answers a choice no longer offered with `delivery: null` (as the API's tests expect); the renderer would also cope with `422 unknown_delivery`.

## The QA worker and the config call (found on CI, 2026-12-23)
The corpus site `store-fashion` has `<luran-products cta="checkout">`, so its page now asks `/_luran/checkout/config` on load. Two things followed:
1. The QA harness's seeded renderer (`src/qa/seed/bundle-site.ts`) did not serve that path: it was a 404, which the QA reports as `QA_REQUEST_FAILED`. It now answers `{"enabled":true}` like the real renderer.
2. With the answer marked `no-store`, Chromium never reported the worker-fulfilled request as finished, and `request.sizes()` in `src/qa/runner.ts` waited forever: `src/qa/bundle-qa.test.ts` hung and the CI step ran into its 15-minute limit. The config answer is now `public, max-age=60`, and the runner bounds `sizes()` at 1.5 s (a request that does not report a size counts as "never completed", which the caller already handled), so no single request can stall a run again.
Lesson for the next part that fetches from the page: a QA-visible endpoint is added to the seeded renderer in the same change.

## Operate / roll back
- **Run the evidence:** `npx tsx scripts/mock-api.ts` and `SITES_SOURCE=api LURAN_API_BASE=http://127.0.0.1:4010/api/v1 RENDERER_KEY=mock-renderer-key SITES_DOMAIN=localhost npx next dev -p 3100 -H localhost`, then `npx tsx scripts/checkout-captures.ts` and `scripts/checkout-evidence.ts`.
- **Verify with Paystack TEST keys (owner, later):** merge the backend PR; in the dashboard save TEST keys under Settings > Payments; on a non-production environment run one checkout with Paystack's TEST card and confirm: the browser lands on `checkout.paystack.com`, Paystack returns to `/_luran/checkout/return?reference=...`, the page goes `Confirming` then `Payment received`, the cart is emptied, and the order shows as a TEST order in the dashboard. Then record the real `authorization_url` shape in the backend guide. Never use live keys to try this.
- **Publish the runtime:** the PR ships `parts.74966c6664c9.js`; published versions keep the runtime they were pinned to (the three older files stay), so existing sites change nothing. A version published afterwards gets the new runtime and can use the checkout. The return page always uses the **current** runtime.
- **Roll back:** revert the PR. Pages pinned to the new runtime (published in between) would load without parts only if its file were deleted from the image: do not delete it; revert by shipping a newer runtime instead if any site was published on it.
- **Settings:** `RENDERER_CLIENT_IP_HEADER` must be set in production (as for forms). Nothing new in the environment; no key of any kind is read or stored by the renderer except the existing `RENDERER_KEY` (sent server to server).

## Follow-ups
- The guide's second polling phase (10 s up to 10 minutes) is replaced by a "Check again" button after 2 minutes; if the owner wants unattended waiting pages, add the phase in `pollOrder`.
- The cart is emptied when the buyer returns and the order is `paid`; a buyer who pays and never returns keeps a stale cart until the next visit.
- No variants, stock, discount codes or shipping in this release (design 5.6).
- Buyer details are retyped on every visit (by design, no PII at rest).
- Failed state copy does not mention refunds (the guide says a `failed` order can be a reversed charge; wording to agree with the owner).
- A bfcache return (back button from Paystack) resubmits the same cart under the same key: the API answers the same order and URL for 24 hours; if that order was meanwhile abandoned at Paystack, confirm with the backend that the replayed URL still works.

## Plain checkout messages (fix/site-checkout-form-delivery)

Every refusal the buyer can see is worded as *what happened, then what to do* (`CHECKOUT_COPY` in `src/api/checkout.ts`, each at most 200 characters because the part shows at most that much, each tested). **Codes and statuses did not change**; only the words, and one new read: `payment_provider_error` now reads `details.reason` (`refused` = Paystack understood the order and said no, so trying again cannot help; anything else, or no reason from an older API, = could not be reached, try again). The API-side table of code -> message is in the API repo's `docs/sop/site-builder-naming-checkout.md`.

| Code (status) | The buyer reads |
|---|---|
| `invalid_quantity` (422) | Each item needs a quantity from 1 to 50. Change the quantity in your cart and try again. |
| `unknown_offering` (422) | One of the items in your cart is no longer for sale. Remove it, or refresh the page, and try again. |
| `offering_unavailable` (422) | `<item name>` is not available right now. Remove it from your cart, or try again later. (name taken from the API's sentence; a fixed "One of the items is not available right now..." when it is not a name) |
| `mixed_currency` (422) | The prices in your cart are not in the shop's currency, or are in two currencies. Empty the cart, add your items again and try once more. |
| `currency_not_supported` (422) | This shop cannot take payments in its currency online yet. Please contact the shop to order another way. |
| `empty_cart` / `too_many_items` (422) | Your cart is empty. Add an item first. / Your cart has more than 40 different items. Remove some, and order the rest separately. |
| `order_too_large` / `not_purchasable` (422) | This order is too large to pay for online... / One of the items cannot be paid for online. Please contact the shop to order it. |
| `price_changed` (409) | Your total changed. Check the new total, then pay. If you have already paid, do not pay again. (A price, delivery choice or code changed. The new total is a new order, so someone who paid and went back could pay twice; the wait-a-minute notice says the same. The API's own message is unchanged.) |
| `payments_test_mode` (409) | This shop is not taking real payments yet. Please contact the shop to order. |
| `payments_not_configured` (409) | This shop has not connected a payment account yet, so it cannot take payments online. Please contact the shop to order. |
| `payments_unavailable` (503) | This shop's payment account is not working right now, so it cannot take payments. Please contact the shop to order. |
| `payment_provider_error` (502) `reason: refused` | The payment service did not accept this order. The total may be very small, or the shop's account may not take this currency. Please contact the shop. |
| `payment_provider_error` (502) otherwise | We could not reach the payment service. You have not been charged. Please try again in a minute. |
| `rate_limited` / `checkout_busy` (429) | Too many attempts. Wait a minute, then try again. / You already have unpaid orders open. Finish paying for one, or try again in about ten minutes. |
| anything undocumented (502 `checkout_unavailable`) | We could not start the payment just now. You have not been charged. Please try again in a minute. |

"Amount below the minimum" has no code of its own: Paystack's minimum differs by currency and is not published by the API, so a total Paystack refuses arrives as `payment_provider_error` with `reason: refused` and the sentence above names the likely causes.
