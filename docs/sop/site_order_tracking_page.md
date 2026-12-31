# SOP: the private order tracking page (shop slice C, task C4)

**What shipped** (branch `feature/site-order-stages`): `GET /_luran/order` on a site's secure address, the page the order emails link to. It shows one order's stage, items, totals, reference and dates. No script, no form, read-only.

## Why
A buyer has no account. The order email carries a private link so they can see where their order is. The link holds a bearer token, so most of the work is keeping that token from leaking.

## How
| Step | Behaviour |
|---|---|
| `?t=<43 chars of base64url>` | No API call. `303` to `/_luran/order` with `Set-Cookie: __Host-luran_order=<token>; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`. Any other query is dropped. The link is reusable, so a mail scanner uses nothing up |
| `?t=` of any other shape, or twice | `404` page "This link is no longer valid.", no cookie set, nothing asked about it (also for a browser that holds a good cookie) |
| no `t`, no usable cookie | `200` "Open the link in your order email. If you just did, allow cookies for this page." |
| no `t`, cookie | `POST {API}/public/sites/{host}/orders/track` with `{"token"}` in the **body**, the renderer key and the visitor's IP (`RENDERER_CLIENT_IP_HEADER`). Redirects are refused |
| API `404 order_not_found` / `site_not_found` | "This link is no longer valid." |
| API `429`, `5xx`, unreachable, odd shape, any other `404` | "Please try again in a minute." with a "Try again" link to the clean address. An API from before the endpoint answers its own `404`: that says nothing about the link |
| Shop unpublished or suspended | the order is still shown (the buyer paid) |
| Not a secure host | nothing: `404`, no cookie |

Page words by stage: `received` "Order received", `packed` "Packed", `shipped` "Shipped", `delivered` "Delivered", `cancelled` "Order cancelled" with "Cancelling does not refund you by itself. The shop handles refunds." A paid order with no stage reads as received. An order whose status is not `paid` claims no stage. An unknown stage is "try again", never a guess. Dates are calendar days in UTC.

**Where the token can and cannot be**
| Place | Protection |
|---|---|
| Address bar, history | gone after the `303` |
| Referer | `Referrer-Policy: no-referrer` on every secure answer |
| Caches | `Cache-Control: no-store` |
| nginx access log | `log_format` records `$uri`, not the query |
| nginx error log | `location ~ "^/_luran/order(/\|$)"` (the path with or without a slash, and under it) with `error_log ... crit`: error lines quote the whole request line |
| Renderer and API logs | never logged by the app; sent to the API in a body, never a URL |
| Page | never written into the HTML |
| Script | there is none, and the cookie is `HttpOnly` |

Not covered: `next dev` prints request lines with their query (development only), and an SMTP provider with click tracking would see the link.

## What's involved
| Path | Change |
|---|---|
| `src/secure/order.ts` (new) | the page |
| `src/app/lsb/secure-order/[host]/route.ts` (new) | route handler behind the proxy |
| `src/proxy.ts` | `/_luran/order` in `SECURE_PAGES` (GET, HEAD) |
| `src/api/checkout.ts`, `checkout-handlers.ts` | `mapOrderTrack` (nothing of a buyer passes), `askOrder` |
| `src/secure/return.ts` | `summary` exported; both pages draw the same totals card |
| `src/api/mock-server.ts` | `orders/track`, `POST /__mock/order-link`, `stage` on `/__mock/order` |
| `deploy/edge/luran-sites-locations.conf` | the new location (`src/secure/edge-order-log.test.ts` checks which paths it takes) |
| `deploy/edge-rehearsal.sh` | step 1d |

## Verification
- `src/secure/order.test.ts` and `src/proxy-secure.test.ts` against the mock API; `npm run lint`; `npm run typecheck`.
- **Not verified:** the real API (built in parallel from the same contract); the real Next server behind nginx (rehearsal step 1d first runs in CI: the `303`, the cookie, the page, the public-host `404`, no token in the access, error or renderer logs, and a control request proving error lines do carry queries when the renderer is down).

## Deploy and roll back
1. Deploy the API first (it must have `orders/track`; order emails stay off until this page is live).
2. Deploy the renderer image by digest with `deploy_renderer_staging.sh` (API repo).
3. **By hand on the server**, or the error log can record tokens: copy the locations file and reload nginx.
```bash
scp deploy/edge/luran-sites-locations.conf <user>@<vps>:/tmp/
ssh <user>@<vps>
sudo cp /etc/nginx/luran-sites-locations.conf /root/luran-sites-locations.conf.before-order-page
sudo install -m 644 /tmp/luran-sites-locations.conf /etc/nginx/luran-sites-locations.conf
sudo nginx -t && sudo systemctl reload nginx
sudo nginx -T 2>/dev/null | grep -A1 -F 'location ~ "^/_luran/order'   # must show the location and its `error_log ... crit`
```
4. Turn off click tracking at the SMTP provider.
5. Only then switch order emails on (`SITE_ORDER_EMAILS_ENABLED`, API repo).

**Roll back:** switch order emails off first, then deploy the previous renderer image. Links already sent answer `404` until it is back. The nginx location is harmless with the old image; to remove it, restore the saved file, `sudo nginx -t`, reload.

## Follow-ups
- Capture the real `orders/track` answers on staging and check them against the mock.
