# SOP: buyer sign-in on the secure address (shop slice D, tasks D6 and D7)

**What shipped** (branch `feature/site-buyer-sign-in`, stacked on `feature/site-order-stages`): sign-in by emailed link, the buyer's account page, and a checkout that knows a signed-in buyer. All server-rendered HTML forms on the secure address; no script. The API side is a separate branch in the API repo.

## Why
A returning buyer had to type everything again and could only find an order through its email. Some shops also want buyers to sign in before ordering.

## How
| Path (secure hosts only, offline shops too) | Behaviour |
|---|---|
| `GET,POST /_luran/sign-in` | email form; the same "Check your email" answer whether or not an account exists |
| `GET /_luran/sign-in/confirm?t=` | no API call: `303` to the clean path with `__Host-luran_link` (10 min). A malformed `t` is `404` |
| `GET /_luran/sign-in/confirm` | `peek`: "Sign in as `<email>`?". Opening a link consumes nothing, so a mail scanner cannot use it up |
| `POST /_luran/sign-in/confirm` | `consume`: sets `__Host-luran_session` (30 days), then to the cart's checkout, else the account. The form carries a hash of the link, so an older page cannot confirm a link opened later |
| `GET,POST /_luran/account` | paid orders with their stage, name/phone/up to 5 addresses, sign out (here or everywhere), delete (needs the tick) |
| Checkout | optional: a "Sign in" link. Required and signed out: the sign-in form replaces the checkout form. Signed in: read-only email, details filled in, saved addresses as choices (a typed address wins) |

Decisions:
- The API enforces everything. The renderer sends the session (`X-Luran-Session`) with the order; `session_expired` and `sign_in_required` come back from the order call, nothing is ordered, and the cookie is dropped when the session is gone.
- The cart survives the trip through the mailbox in `__Host-luran_cart` (ids and quantities, 30 min), set only when sign-in is on, cleared on the way to payment.
- If the API cannot say who a signed-in buyer is, checkout says "try again" rather than showing a guest form. A form the buyer already filled in is kept.
- A shop without sign-in behaves as before: no new cookie, no account call, and any session cookie is neither read nor sent.
- "Your account" in the cart drawer appears only when `checkout/config` has a secure `account_url`.
- Nothing typed by anyone is written unescaped. Tokens, sessions and addresses are never logged.

## What's involved
| Path | Change |
|---|---|
| `src/secure/sign-in.ts`, `account.ts`, `session.ts` (new) | the pages and cookies |
| `src/secure/checkout.ts` | signed-in, required and expired behaviour |
| `src/secure/csrf.ts`, `respond.ts`, `page.ts`, `order.ts` | shared form reading, several cookies, redirect, styles, stage words |
| `src/app/lsb/secure-sign-in`, `secure-confirm`, `secure-account` (new), `src/proxy.ts` | routes on secure hosts |
| `src/api/account.ts` (new), `checkout-handlers.ts`, `checkout.ts`, `client.ts`, `schema.ts`, `rate-limit.ts` | account calls; `signIn` from `secure-host`; `account_url`; limits 10/min (sign-in), 60/min (account) |
| `src/parts/*`, `public/parts/` | the drawer link (new hash `31cbc374107c`) |
| `src/api/mock-server.ts` | account routes; `/__mock/sign-in`, `/mail`, `/expire-link`, `/revoke-sessions` |
| `deploy/edge/luran-sites-locations.conf` | sign-in paths write nothing below `crit` to the error log |
| `deploy/edge/luran-sites-proxy.conf` | a visitor's own `X-Luran-Session` header is removed |
| `deploy/edge-rehearsal.sh`, `edge-rehearsal-mock.ts` | step 1e |

## Verification
- `src/secure/sign-in.test.ts`, `account.test.ts`, `checkout-sign-in.test.ts`, `edge-order-log.test.ts`, `src/proxy-secure.test.ts`, the parts tests (drawer link in a real browser) and `src/api/checkout.test.ts`, against the mock API; lint, typecheck, `npm run check:parts`.
- **Not verified:** the real API (built in parallel from the same contract); the real Next server behind nginx (rehearsal step 1e first runs in CI: ask, open, confirm, account page, public-host `404`, no token, session or address in the access, error or renderer logs, also with the renderer down).

## Deploy and roll back
1. API: migrate and deploy with buyer sign-in switched **off**.
2. Renderer image by digest (`deploy_renderer_staging.sh`, API repo).
3. **By hand on the server**, or the error log can record sign-in tokens: copy both files and reload nginx.
```bash
scp deploy/edge/luran-sites-locations.conf deploy/edge/luran-sites-proxy.conf <user>@<vps>:/tmp/
ssh <user>@<vps>
sudo cp /etc/nginx/luran-sites-locations.conf /root/luran-sites-locations.conf.before-sign-in
sudo cp /etc/nginx/luran-sites-proxy.conf /root/luran-sites-proxy.conf.before-sign-in
sudo install -m 644 /tmp/luran-sites-locations.conf /etc/nginx/luran-sites-locations.conf
sudo install -m 644 /tmp/luran-sites-proxy.conf /etc/nginx/luran-sites-proxy.conf
sudo nginx -t && sudo systemctl reload nginx
sudo nginx -T 2>/dev/null | grep -A1 -F 'location ~ "^/_luran/sign-in'   # the location and its `error_log ... crit`
sudo nginx -T 2>/dev/null | grep -F 'X-Luran-Session'                    # proxy_set_header X-Luran-Session "";
```
4. Confirm click tracking is off at the SMTP provider (it would see the links).
5. Switch the API flag on, then deploy the dashboard.
6. Republish sites, so they load the new parts file and show "Your account" in the drawer.

**Roll back:** switch the API flag off first (checkout and pages return to guest-only), then deploy the previous renderer image if needed. The nginx changes are harmless with the old image; to remove them, restore the saved files, `sudo nginx -t`, reload.

## Follow-ups
- Capture the real account answers on staging and check them against the mock.
- The 16 KiB form cap: five saved addresses that are all near 500 characters in a non-Latin script would not fit in one save (a `413` page). Raise the cap for the account form (renderer and nginx) if it ever happens.
- With sign-in required, a session that ends while the form is open shows the sign-in form, so the typed delivery details are not kept (the cart is).
