# SOP: preview hardening (`Sec-Fetch-Dest`, optional single-use token, header proof)

**What shipped (2026-12-19, branch `fix/preview-hardening`):** a draft preview may only be redeemed and shown inside an iframe (where the browser says so); an opt-in single-use mode for preview tokens (`PREVIEW_SINGLE_USE=1`, default off); the preview response headers pinned by tests and by a live check against a production build. Builds on `renderer-preview-token-hygiene.md`. Contract text: `docs/public-api.md` section 6.

## What was already true (so not rebuilt)
The ask listed six properties. Five already held from the token-hygiene PR (#6), and this PR pins them with tests and live proof rather than changing them:

| Property | State | Where |
|---|---|---|
| `Referrer-Policy: no-referrer` | already on every preview response and every `pt` response | `previewHeaders()`, `harden()` |
| `X-Robots-Tag: noindex, nofollow` | same | same |
| Never in a shared cache | `Cache-Control: private, no-store` from the proxy; the live Next response to the draft is `private, no-store` (verified, below). Draft pages are rendered on `/p`, never ISR | same |
| `?preview=1` is never cacheable, whatever happens to it | Review fix: `proxy()` hardens (`private, no-store`, `no-referrer`, `noindex`) every response to a request with `?preview=1` or `pt`, including the refusals and the **published page it falls back to** when the cookie is missing or the browser says `document`; before, that fallback carried the public `s-maxage` caching. A request without `?preview=1` keeps its normal ISR headers (tested, and checked live: 40 PASS) |
| No primary-host redirect for preview or QA requests | Re-review finding: a published site with a custom domain answered a `?preview=1` request that lacked a live cookie with a 308 to `https://<primaryHost>/...`. A headless browser follows that by itself, carrying its `X-Luran-Qa` header to a customer-controlled name. A request with `?preview=1` or `X-Luran-Qa` is now served in place; a normal visit is still redirected (`src/proxy-primary.test.ts`, fails on the old proxy). **Edge:** `luran-sites-http.conf` + `luran-sites-proxy.conf` blank `X-Luran-Qa` unless the request comes from an address listed in `geo $luran_qa_worker` (default: nobody). Checked with a throwaway nginx and an echo upstream: nothing listed, the header never reaches the upstream; the sender's address listed, it does. `nginx -t` passes. `deploy/edge-rehearsal.sh` now sends a forged `X-Luran-Qa` and expects it dropped, but was **not run** (it needs the full rehearsal stack) |
| QA worker exception (`QA_RENDER_SECRET`, header `X-Luran-Qa`) | Review finding from the QA gate: the worker's headless Chromium loads the draft as a top-level `document`, which the `Sec-Fetch-Dest` rule refuses, so the gate checked the wrong page. The worker cannot set that header, so it proves itself with a shared secret instead; the exception lifts only the iframe rule (a valid token for the site is still needed), the secret is compared in constant time against a comma list (rotation by overlap), ignored when under 24 characters, removed before rendering, and the edge should drop the header for everyone but the worker. Rejected: letting any request that sets `Sec-Fetch-Dest: iframe` by hand through (the check already is not a defence against curl); an "audience" claim in the token (the API would have to mint a different token for QA and the worker would still arrive as a document). Tests: `src/proxy.test.ts` |
| `frame-ancestors` from `PREVIEW_FRAME_ANCESTORS` | the dashboard origin(s); unset in production = `'none'` (fail closed) | `previewHeaders()` |
| Token removed from the visible URL | **stronger than `history.replaceState`**: the server answers the first request with `303` to the same URL without `pt` and puts the token in an httpOnly cookie, so the token is never in the document's URL, in `location`, in history or in a `Referer`. A client-side `replaceState` would run only after the page loaded with the token in the URL (and in the edge log), and it would need script in a page the tenant's visitors also load. Not added | `proxy.ts` exchange step |
| Editor and reload still work | reloads carry the cookie (Max-Age = the token's remaining life, at most 30 min), not the token | verified live, below |

## New: `Sec-Fetch-Dest: iframe`
| Decision | Why |
|---|---|
| Where the request carries `Sec-Fetch-Dest`, it must be `iframe`, both to **redeem** a token (else `303` clean, no cookie) and to **serve** a draft (else `?preview=1` is ignored and the normal published page renders) | A leaked preview link pasted into an address bar or opened from a chat is a `document` request. The browser sets that header and page script cannot forge it, so the link shows nothing outside the editor |
| A request with no `Sec-Fetch-Dest` is let through | Old browsers, curl, tests and some privacy tools omit it. The check never blocks the editor on a browser that does not send it |
| Limit, stated plainly | It stops browser-based replays only. A script (curl) can send `Sec-Fetch-Dest: iframe` itself. The signature, the 30-minute life, the per-site `sub` and the optional single use are what stop that |
| Local disk harness (`PREVIEW_ALLOW_UNSIGNED`) is not subject to it | Development only; production refuses that setting at boot |
| Consequence for the dashboard | "Open preview in a new tab" no longer shows the draft. Today the editor only frames it (`PreviewFrame.tsx`); if a new-tab button is wanted, it needs its own design |

## New: optional single-use `jti`
**Analysis.** The editor frame is loaded by setting `iframe src` to the minted link, and the dashboard mints a fresh link for each load (after an edit, on "Try again", on expiry): each has its own `jti`. Browser reloads of the frame use the cookie, not the token. So a strict single-use rule at the **exchange** step fits the editor as built. The risks of enabling it:

| Risk | Detail |
|---|---|
| Memory is per process | With more than one renderer replica a replay can land on another one, so it is a seatbelt for one replica, not a guarantee. A real guarantee needs shared state: a redeem endpoint on the API (Redis `SET NX` on `jti`) called on every exchange, which puts the API on the preview path |
| Restart forgets | A restart reopens the window for tokens still inside their 30 minutes |
| A lost first response | If the first `303` (with the cookie) is lost in transit and the browser retries the same URL, the retry is refused: the frame shows the published page or a "not available" page and the editor does not notice. The cost is a visible but confusing failure |
| Dashboard coupling | Any future dashboard change that re-navigates the frame to the same link (a "refresh" button that re-sets `src`, a tab restore) breaks silently |
| Value | The token is a bearer credential only until redeemed and for at most 30 minutes; it never reaches `Referer`, history or a cache. What single use adds is protection against a link leaked from an edge log or the dashboard's memory being replayed by a script that forges `Sec-Fetch-Dest`. Real, small |

**Decision: implemented behind `PREVIEW_SINGLE_USE=1`, default off; recommend enabling it on staging once the dashboard's reload paths have been exercised there, and in production only with one renderer replica (or after the API-side redeem endpoint exists).** Off by default keeps staging's current image/API behaviour unchanged. With it on: the first exchange of a `jti` sets the cookie; a replay of the same token gets `303` clean and no cookie (the visitor sees the normal page); a refused attempt (wrong `Sec-Fetch-Dest`) does **not** burn the token; a cookie reload never claims anything. Memory: at most 5000 ids, expired ones dropped as new ones arrive, oldest dropped at the cap.
Rejected: refusing the whole exchange when the id is already seen **and** the cookie is present (adds nothing); keeping the id in the cookie (the cookie IS the token); signing a second renderer-side cookie (new secret to manage, no extra protection against the replay that matters).

## What's involved
`src/api/preview-guard.ts` (new: `framedOrUnknown`, `claimPreviewJti`, `singleUseEnabled`), `src/proxy.ts` (two call sites), `src/proxy.test.ts` (+6 tests), `scripts/verify-routing.ts` (+7 live checks, and 4 older preview checks brought up to the 303 behaviour of the hygiene PR: they had been failing since #6; each `mint` now has a unique `jti`), `docs/public-api.md` section 6, `docs/runbook/renderer-staging.md` (env table), `docs/evidence/preview-hardening/routing-verification.txt`.

## Verification
- `npx tsx --test src/proxy.test.ts src/api/security-headers.test.ts src/config/production-env.test.ts`: 29 pass. The new tests fail on the old proxy (Sec-Fetch-Dest and single use, checked by restoring the old file); the header tests pin behaviour that was already there.
- Live, production build (`next build --webpack`, `next start`, mock API, `LURAN_LOCAL_VERIFY=1`, `PREVIEW_SINGLE_USE=1`, `PREVIEW_FRAME_ANCESTORS=https://app.example.test`): `npx tsx scripts/verify-routing.ts` = **39 PASS, 0 FAIL** (`docs/evidence/preview-hardening/routing-verification.txt`). The served draft carries `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`, `Content-Security-Policy: frame-ancestors https://app.example.test`; the same token opened as a `document` gets `303` and no cookie; the same cookie as a `document` shows the published page; the iframe reload (cookie) keeps showing the draft; with single use a replay of the token has no cookie while the first exchange's cookie keeps working.
- `eslint`, `tsc --noEmit` clean.
- **Not run:** a real browser iframe inside the real dashboard (no staging editor session available here), so `Sec-Fetch-Dest` was sent by hand; Safari's third-party-cookie blocking (the cookie flow is unchanged and has the same Safari limit as before); more than one replica.

## Operate / roll back
`PREVIEW_SINGLE_USE=1` turns single use on (unset or anything else = off); `PREVIEW_FRAME_ANCESTORS` is unchanged. **Deploy order: independent of the API.** The renderer change needs no API change; the dashboard already uses an iframe. Revert the PR to remove everything; switching single use off needs only the env unset and a restart.

## Follow-ups
- Decide with the dashboard whether a new-tab preview is wanted.
- An API-side redeem endpoint if production runs several replicas and single use must be a guarantee.
- Browser check of the iframe flow on staging (Chrome and Safari) once the dashboard editor is deployed there.
