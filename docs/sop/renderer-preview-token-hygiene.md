# SOP: preview token hygiene (`pt`)

**What shipped (2026-12-19, branch `fix/preview-token-hygiene`, from the backend security review):** every request that carries a `pt` preview token is answered with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`, never enters the ISR or a shared cache, and has the token stripped from every URL the renderer builds. Contract text: `docs/public-api.md` section 6, "Token hygiene".

## Why
`pt` is a bearer credential that unlocks a draft. The earlier proxy cleaned the URL only when the token verified. For an invalid, expired, wrong-site or unflagged (`pt` without `preview=1`) token it fell through to the normal published page and rewrote to `/t/<host>/<path>?preview=1&pt=<token>`: the page response had the public ISR headers (`strict-origin-when-cross-origin`, cacheable) and the token sat in a rewrite URL. A token that was valid for a moment, then expired, could therefore ride into a Referer or a cache key.

## How (smallest change that satisfies all three asks)
| Decision | Why |
|---|---|
| Keep the existing "cookie then redirect" flow; extend it to **every** `pt` | The cookie flow already existed and is the smaller change than "keep the token in the URL with headers". It also keeps tokens out of history |
| One wrapper (`proxy` calls `route`, then `harden`) sets `no-store`, `no-referrer`, `noindex` on any response to a request with `pt` | Covers redirects, status pages, 404 for internal prefixes, renderer hosts and upstream-failure pages in one place, so a new branch cannot forget it |
| Failing token (expired, wrong site, tampered, junk, empty, repeated, no `preview=1`): 303 to the URL without `pt`, **no cookie** | The visitor gets the normal page afterwards; a bad token can never show a draft and never reaches a rendered or cached page |
| Cookie stays `SameSite=None; Partitioned` (not Lax) | The dashboard embeds the preview in a cross-site iframe; a Lax cookie would never be sent. Host-only, httpOnly, Secure, `Max-Age` = remaining token life (at most 30 minutes) |
| Logging | The renderer logs no request URLs and no error text includes one; `next dev` request logging is development-only. Edge access logs (nginx, CDN, API) are the operator's: log `$uri`, or strip `pt=` |

## What's involved
`src/proxy.ts` (`harden`, `withoutToken`, `route`), `src/proxy.test.ts` (5 tests, written against the old behaviour first: 3 failed before the change), `docs/public-api.md` section 6.

## Verification
`npx tsx --test src/proxy.test.ts`: valid token -> 303, cookie flags, Max-Age under 30 min, clean Location; expired / wrong site / tampered / junk -> 303 clean, no cookie, hardened, no token in Location or rewrite headers; no-flag, empty and repeated `pt` stripped; missing host, internal `/t` prefix and renderer host hardened; requests without `pt` keep their normal headers. `tsc` and lint clean. Not run: live browser iframe preview (needs the API's signed tokens; unchanged cookie attributes).

## Suspended tenants
Unchanged and already correct: the API's `suspended` state (abuse) makes the proxy answer a self-contained neutral page, `410 "This site is no longer available"` for `abuse` and `503` for paused reasons, with no tenant content and no reason shown. A `POST /api/revalidate` for `site:`/`bound:`/`host:` tags purges the ISR tag with `expire: 0` (blocking) and clears the proxy's 15 s gate cache for those hosts, so a suspension is visible on the next request. Proven in `scripts/verify-routing.ts` (29 checks, live) and `src/api/api.test.ts`.

## Follow-ups
- Operator: strip `pt=` from edge access logs (nginx `log_format` with `$uri`).
- If the API ever sends `state: "suspended"` with `suspension: null`, the renderer treats it as `owner_paused` (503 "temporarily unavailable"). The abuse case needs `suspension.reason: "abuse"`; confirm with BE (guide section 6, PR #283).
