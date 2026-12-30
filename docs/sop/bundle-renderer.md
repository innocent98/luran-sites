# SOP: Renderer serves bundles (S2 T2 to T8)

Part of the chat-first site builder. The renderer (this repo) serves a published **bundle** (pages of sections, one css, one js, image slots: `docs/sop/bundle-contract.md`) as raw HTML under a strict CSP, next to the old spec renderer, which stays until stream S8 deletes it.

This SOP grows with the three renderer PRs. Status: **PR A (serve + CSP: T2, T3) shipped; PR B (parts runtime, pinning: T4, T5) shipped**; PR C (preview bridge, widget, evidence: T6 to T8) shipped; the checkout part (S6b) replaced the `<luran-checkout>` stub, see `docs/sop/site-checkout-part.md`.

## PR A: serve and CSP (T2, T3)

**What shipped (2026-12-20, branch `feature/bundle-renderer`):** a published version that carries a `bundle` is served by new internal route handlers under the strict bundle CSP; a version with only a `spec` still goes through the old ISR pages. Hashed css and js files, live data endpoints for the parts, signed previews of bundle versions, a Playwright proof that the CSP stops hostile markup.

### Why
The old path is a React page whose inline flight scripts force `script-src 'unsafe-inline'`. A bundle holds AI-written html, css and js, so the page must carry no inline script at all and the browser must refuse everything the safety scan might miss. That rules out a Next page: bundle pages are raw HTML built by `assembleDocument`.

### How
| Decision | Why | Rejected |
|---|---|---|
| Route handlers `/lsb/{doc,preview,asset,passet,data,pdata}/<host>/...` reached by proxy rewrite; `/lsb` is reserved like `/t /p /f` | a handler returns exact bytes and headers; Next pages cannot be free of inline script | one `page.tsx` for both formats |
| The proxy picks the renderer from the gate (`format: "spec" \| "bundle"`, from the by-host payload) and, for a preview, from the version itself (`previewFormat`, cached per immutable version) | the draft may be a bundle while the published version is a spec during the transition | guessing from the host |
| `tenantCsp()` is the pinned string; the old policy is renamed `specTenantCsp()` | both renderers coexist; S8 deletes the old one | changing the old policy for everyone |
| css and js are `/_luran/site.<sha256-12>.css|js`, content addressed, `immutable`. The last documents' files are also kept in a byte-bounded in-memory store keyed by host AND file. A **draft's** files are kept under a separate `preview:` key and are read only through the cookie-gated `/lsb/passet` route (`private, no-store`); the public path never serves them | a visitor holding a page from before a publish, and a draft preview, ask for hashes that are not the published ones. Keyed by host because a 12-hex hash is 48 bits: one tenant must not be able to supply another's file | serving any hash from any host |
| Google Fonts: the `<link>` is built from the allow-listed families the css names (`src/bundle/fonts.ts`) | a bundle has no font field and the css may not `@import` | a `fonts` field in the contract; `@import` |
| Image slots: `<img data-slot>` always gets its `src` from the bundle's slot (never from the markup); no source or a non-Cloudinary URL gives the neutral SVG pattern; `source.kind=offering` uses the offering's image from the by-host data | a slot must never be an empty box or a tracking pixel | trusting `src` in section html |
| `/_luran/data/{products,reviews,hours,contact}` derived from the by-host `bound` (cached by the Next data cache, purged by the existing revalidate tags); `contact` exposes WhatsApp number, address and geo only | no new backend endpoint needed; the number never lives in cached HTML | embedding tenant data in the page |
| `by-host` gains `bundle` and `partsHash` (`parts_hash` also accepted); a bundle wins over a spec; a malformed hash is refused | the API contract in `docs/public-api.md` | |
| Unknown page: themed 404 (site header, footer and css), `noindex`; a trailing slash is the same page; paths are lowercase only | never the home page for an unknown path | |

### What's involved
`src/bundle/{assemble,fonts,serve,load,parts-manifest}.ts`, `src/app/lsb/**/route.ts`, `src/proxy.ts` (`luranResource`, preview format), `src/api/{client,schema,mock-server,security-headers}.ts`, `fixtures/bound/{store-fashion,portfolio-developer,law-firm,restaurant}.json` (data for the 4 corpus sites in the mock API), `.github/workflows/ci.yml` (Chromium for the CSP test).

### Verification
Tests: `src/bundle/assemble.test.ts` (document shape, escaping, slots, fonts, 404), `serve.test.ts` (headers, hashes, tenant isolation of remembered files, data clamps), `src/proxy-bundle.test.ts` (routing, `/_luran` 404s, preview cookie rules), `src/api/security-headers.test.ts` (the exact CSP string, no `'unsafe-inline'` in `script-src`), `src/bundle/csp.test.ts` (real Chromium: inline script, external script, inline handler, `javascript:` URL, `eval`, `new Function`, string timers, cross-origin `fetch`, WebSocket, beacon, form to another host, `@import`, external stylesheet, font, iframe, object, `<base>`: all blocked, the "evil" server receives zero requests; positive controls for the tenant's own script, same-origin fetch and `style=` attributes; the four corpus sites load with zero violations). Mutation check: adding `'unsafe-inline'` to `script-src` makes the browser test fail. Live (dev server + mock API): page, css, 404, bad hash, data answered with the headers above.

### Operate / roll back
Roll back by reverting the PR: spec sites never touched the new code. The proxy answers `/_luran/*` with a JSON 404 for anything it does not recognise (including on spec sites). Extra CSP origin for the Luran chat widget: `LURAN_WIDGET_CHAT_ORIGIN` (one https origin, default unset).

### Follow-ups
Remembered css/js are per process: with several renderer replicas a visitor who loaded a page just before a publish can miss the old file (reload fixes it). Parts runtime, pinning, bridge, widget: PR B and C.

## PR B: parts runtime and pinning (T4, T5)

**What shipped (2026-12-20, branch `feature/bundle-parts`):** the eight `<luran-*>` custom elements of the plan's table 2.3 as one minified file, built into `public/parts/parts.<hash>.js` and served for every hash the image still ships, so a published version keeps the runtime it was published with.

### Why
A bundle's html may only name Luran's elements for anything that is a real function (forms, products, WhatsApp, chat, reviews, hours, map). The runtime must be reviewable and must not widen the page's attack surface: it runs under `script-src 'self'` and handles text that came from the API and from visitors.

### How
| Decision | Why | Rejected |
|---|---|---|
| All dynamic text through `textContent`; attributes through `setAttribute` from an allow-list (`src/parts/dom.ts`); a test greps the sources and the built file for `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, string timers, `DOMParser`, `srcdoc` | an offering named `<img src=x onerror=alert(1)>` must show as text | a sanitiser library |
| Light-DOM custom elements (no shadow root), defaults written with `:where()` (zero specificity) in a constructed stylesheet | the tenant's own css must win without `!important` and must be able to style the parts | shadow DOM (tenant css could not reach it) |
| Pure rules (attribute clamps, field list, secret refusal, price, `wa.me` link, open-now with overnight shifts) in `src/parts/logic.ts`, tested in Node; behaviour tested in real Chromium under the real CSP | fast, exact unit tests plus proof in the environment that matters | jsdom |
| `<luran-form>` reuses the existing protocol and timing rules (`src/blocks/lib/started.ts`: signed `startedAt` from `/start`, 3 s minimum fill, idempotency key, 202 / 422 / 429 handling). A field list with a secret-like word (`password`, `pin`, `card`, `cvv`, `otp`, `bvn`, `ssn`, `token` ...) refuses the **whole** form; unknown field tokens are dropped; no honest field left means no form | one form behaviour across both renderers; the contract promises "refuses secret-like field names" | silently dropping only the bad field |
| `<luran-chat>` calls `Luran.open({prompt})` (T7); with no widget on the page it falls back to a `wa.me` link, or draws a button that does nothing harmful | works before T7 ships | hiding the element |
| `<luran-checkout>` is the cart button and drawer (stream S6b, `docs/sop/site-checkout-part.md`): cart in `localStorage["luran-cart"]`, pay through `POST /_luran/checkout`, redirect only to `https://checkout.paystack.com`; `cta="checkout"` adds to that cart on a page that has a `<luran-checkout>` (the old `<html data-luran-checkout>` switch is gone) | one cart, one payment path, the browser never decides a price | a cart per tenant script; payment built by the model |
| `<luran-map>` embeds `https://www.google.com/maps/?q=<address>&z=<zoom>&output=embed` (under the CSP's `https://www.google.com/maps/` prefix) | the pinned `frame-src` | a static map image |
| esbuild (dev dependency) builds one IIFE, `parts.<sha256-12 of the bytes>.js`; `public/parts/manifest.json` lists `current` and every hash ever built; the build never deletes a file; CI runs `npm run check:parts` and fails when the committed build is not what the sources make | pinning needs old files to stay in the image; an unreviewed runtime must not slip in | building in the Docker image only (old hashes would vanish) |
| `/_luran/parts.<hash>.js` is served only for hashes in the manifest whose file exists (`src/bundle/parts-serve.ts`); any other hash is 404. A draft (no `partsHash`) runs `current` | the pinning guarantee | serving any file under `public/parts` |

### What's involved
`src/parts/{dom,data,style,logic,contact,form,products,simple,cart,pay,checkout,checkout-return,runtime,index}.ts`, `scripts/build-parts.ts` (`npm run build:parts`, `npm run check:parts`), `public/parts/` (committed), `src/bundle/{parts-manifest,parts-serve}.ts`, `src/app/lsb/asset/[host]/[file]/route.ts`, `.github/workflows/ci.yml`, `package.json` (esbuild).

### Verification
`src/parts/logic.test.ts` (rules), `src/parts/guard.test.ts` (no markup-parsing APIs in sources or build), `src/parts/parts.browser.test.ts` (real Chromium under `bundleHeaders()`: per element happy path, missing data draws nothing, limits clamped, `products renders an offering named "<img src=x onerror=alert(1)>" as text`, `unknown luran-* element is inert`, form success / 422 / secret-like refusal, WhatsApp number and cart, chat opens the widget or falls back, reviews as text, open-now, map URL; zero CSP violations and zero dialogs). Mutation check: setting `innerHTML` in the products part makes the XSS test fail. `src/bundle/parts-serve.test.ts` (`an old published version keeps loading its pinned runtime after a new runtime ships`, unknown hash 404, unlisted file not served, broken manifest means no runtime).

### Operate / roll back
Change the runtime: edit `src/parts`, run `npm run build:parts`, commit the new `public/parts/parts.<hash>.js` and the manifest. Never delete an old `parts.<hash>.js` while a published version may be pinned to it. Roll back by reverting the PR (bundle pages then load no parts; spec sites are untouched).

### Follow-ups
The backend must record `parts_hash` (the manifest's `current`, from the renderer) on publish. The renderer cannot know it; nothing exposes it yet except `public/parts/manifest.json` in the image (an API route is proposed in the report). The Google Maps embed URL form is not verified against Google live. A published hash that was dropped from an image makes that page load without parts (not with a different runtime).

## PR C: preview bridge, widget prompt, evidence (T6, T7, T8)

**What shipped (2026-12-20, branch `feature/bundle-bridge`):** the dashboard bridge for bundle previews, `Luran.open({prompt})`, screenshots of the four corpus sites, and a readability fix to the parts' default button style (which published a second runtime hash: the first stays served, which is the pinning working as designed).

### Why
The dashboard edits a site by clicking a section in the preview and re-reading one section after the AI patches it. The widget needs a way to start a conversation from a page button (`<luran-chat prompt>`).

### How
| Decision | Why | Rejected |
|---|---|---|
| `src/bridge/preview-bridge.ts` -> `public/parts/preview-bridge.js` (fixed name, built with the runtime and checked by `check:parts`). The preview document names it (`<script src="/_luran/preview-bridge.js">`); the proxy sends it to the cookie-gated `/lsb/passet` route only; the public `/lsb/asset` route has no such file (404); never cacheable | "no bridge code on published pages" is enforced at three points: the document builder, the route and the cache header | one shared asset route |
| Messages go to ONE origin: `location.ancestorOrigins[0]` (already limited to the dashboard by the preview CSP's `frame-ancestors`); where a browser has no `ancestorOrigins` (Firefox) the origin is learned from the first message of `window.parent`. Never `"*"`. Incoming messages must come from `window.parent` AND that origin | a sibling window, even one on the dashboard's own origin, cannot drive the preview | trusting `document.referrer` (the preview sends `Referrer-Policy: no-referrer`) |
| `luran:select {page, id, rect}` on a click inside any `[data-luran-section]` (the layout header and footer are sections too); the click is swallowed | editing must not navigate or submit | letting links run |
| `luran:refresh {id}`: re-fetch this same signed preview URL, take that one section from the answer (`DOMParser`, nothing in it runs), swap it, follow a changed stylesheet hash, answer `luran:refreshed` / `luran:refresh-error`. Parts inside the new section upgrade by themselves | one section swaps in place, with no full reload and no lost scroll | reloading the frame |
| All internal links get `?preview=1` | a page reached by the address bar or the dashboard's page switcher stays a preview | |
| Widget: `public/luran-widget.js` is a vendored, minified build. `open({prompt})` now keeps the prompt (<= 300 code points), and once the chat app has said `luran:ready` posts it ONE `{type:"luran:prefill", prompt}` message (to the chat app's origin only), for a new conversation only, once per conversation | the chat app owns the message box; the widget only hands over text | passing the prompt in the iframe URL (it would reach logs) |
| Evidence: `scripts/bundle-evidence.ts` walks each page once (sections reveal on scroll) and screenshots it at 360 and 1280 px; it fails if any page logs a CSP violation | | |

### What's involved
`src/bridge/preview-bridge.ts`, `scripts/build-parts.ts` (`public/parts/preview-bridge.js`), `src/bundle/parts-serve.ts` (`bridgeFileResponse`), `src/app/lsb/passet/**`, `src/proxy.ts`, `public/luran-widget.js` (patch noted in its first line), `src/blocks/client/luran.ts`, `src/parts/style.ts`, `scripts/bundle-evidence.ts`, `docs/evidence/bundle-renderer/*.png`.

### Verification
`src/bridge/preview-bridge.browser.test.ts` (real Chromium; the "dashboard" is another origin; ready message, select with id/page/rect, links not followed and `preview=1`, refresh swaps exactly one section, a sibling window on the dashboard's own origin cannot drive it, unknown id answered with an error; mutation check: dropping the source check fails the sibling test), `src/proxy-bundle.test.ts` (bridge reachable only with a preview cookie), `src/bundle/parts-serve.test.ts` (public path has no bridge), `src/blocks/client/luran-prompt.browser.test.ts` (the real widget against a fake chat app: prefill once, never twice, not with a conversation, clipped, ignored when not text), `src/blocks/client/luran.test.ts`. Evidence: the four corpus sites loaded through the real proxy against the mock API, zero CSP violations, products/reviews/hours/WhatsApp rendering live data (`docs/evidence/bundle-renderer/`).

### Operate / roll back
Revert the PR. The previous runtime hash stays in the manifest, so published versions pinned to it are unaffected. To regenerate the evidence: mock API (`npx tsx scripts/mock-api.ts`), `SITES_SOURCE=api LURAN_API_BASE=http://127.0.0.1:4010/api/v1 RENDERER_KEY=mock-renderer-key SITES_DOMAIN=localhost npx next dev -p 3100`, then `npx tsx scripts/bundle-evidence.ts`.

### Follow-ups
1. The chat app (`chat.luranai.com/widget`) must act on `{type:"luran:prefill", prompt}`; until then the prompt is delivered but not shown.
2. (Done in PR D below.) `<luran-chat>` only opens the widget when `window.Luran` exists. A bundle page could not load the widget: its CSP has `script-src 'self'` and `connect-src 'self'`, and the widget calls the Luran API for its config. Needed: serve the widget from `/_luran/` on the site's own host, proxy its one config request (`/widget/public/config/<tenant>`) same-origin, and carry `tenantId` and the public key in the by-host payload. Until then `<luran-chat>` falls back to a WhatsApp link.
3. Firefox has no `ancestorOrigins`: the dashboard must send a first message (any `luran:*`) before the bridge answers there.
4. The corpus sites' own css has weak spots visible in the screenshots (a very tall hero image on desktop, low-contrast footer labels); that is the design guide's job (stream S3), not the renderer's.

## PR D: the chat widget on bundle pages (deviation from the pinned CSP, lead-approved 2026-12-20)

**What shipped (branch `feature/bundle-widget`):** a bundle page can run the Luran chat widget under the pinned CSP, which has no third-party script origin and `connect-src 'self'`.

### The deviation (document of record)
The pinned CSP string has `frame-src https://www.youtube-nocookie.com https://player.vimeo.com/video/ https://www.google.com/maps/` (the Vimeo player added 2026-12-30, `site-video-embeds.md`) and no place for the chat app, which is an iframe. The one addition, approved by the lead:

| | |
|---|---|
| Added | exactly one origin in `frame-src`: the Luran chat app, `LURAN_WIDGET_CHAT_ORIGIN` |
| Where it comes from | that environment variable ONLY. Never tenant data, never a bundle, never a request |
| Accepted shape | `https://host[:port]`: https, no path, no wildcard, no list, no other scheme. Anything else is ignored (the CSP is then exactly the pinned string and the site gets no widget) |
| Everything else | unchanged: `script-src 'self'`, `connect-src 'self'` stay. The widget script and its config call are made same-origin (below) instead of widening those |
| Tests | `src/api/security-headers.test.ts`: the pinned string without the variable and with it, and a parse of `frame-src` that must only ever contain youtube-nocookie, the Vimeo player, google maps and that one origin, against 12 hostile values; `src/bundle/csp.test.ts`: real Chromium runs the real widget with zero violations and still blocks a frame to any other origin |
| Spec sites | keep `specTenantCsp()` until stream S8 removes the old renderer |

### How
| Decision | Why |
|---|---|
| `/_luran/widget.js` is the vendored widget served from the site's own host; `/_luran/widget-init.js` is one `Luran.init(...)` call with the site's `tenantId` and PUBLIC `pk_live_` key | `script-src 'self'`: no CDN, no inline script |
| `/_luran/widget-api/widget/public/config/<tenantId>` is the widget's one API call, answered by the renderer (`src/bundle/widget.ts`): GET only (`405` otherwise), tenant from the HOST (a different id in the path is `404`, the client's own `x-api-key` header is never forwarded), 30 requests a minute per client address and host (`429` with `retry-after`), 60 s cache, only `tenant_id`, `position`, `primary_color`, `greeting_message` leave (each validated), upstream errors are a plain `502` | `connect-src 'self'`; nothing a tenant can influence reaches another host; no secret or internal field can leak |
| The credentials arrive in the by-host payload as `widget: { tenantId, publicKey }` (absent or null: no widget). Backend contract item | the bundle has no place for them, and they are not tenant-editable |
| The scripts are in the page only when the site has credentials AND `LURAN_WIDGET_CHAT_ORIGIN` is valid AND the chat app URL (`LURAN_WIDGET_CHAT_APP_URL`, default `<origin>/widget`) is on that same origin; never in a preview | one consistent switch; a half-configured environment shows no widget rather than a broken one |
| `<luran-chat>` treats a widget that is loaded but not initialised (its config call failed) as absent and falls back to WhatsApp | no dead button |

### Operate
Set `LURAN_WIDGET_CHAT_ORIGIN` (and `LURAN_WIDGET_API_BASE` or `LURAN_WIDGET_ENV` for a non-production stack) in the renderer's environment; without the origin no bundle page shows the widget. Rollback: unset the variable. A startup check that production sets it was not added (lead: optional); a missing variable only means no chat widget.

### Follow-ups
The backend must send `widget` for bundle versions. The chat app must act on `luran:prefill`. The config cache and rate limit are per process.

## PR E: review fixes (Opus review of #18 to #21; base `feature/bundle-widget`)

| # | Finding | Fix | Test |
|---|---|---|---|
| 1 MEDIUM | On a live bundle site every `/_luran` request went to the public routes and ignored the preview cookie, so an owner editing a published site lost the bridge and the draft's own css and js | with a valid preview cookie for THIS site, the bridge, `site.*` files and data go to `/lsb/passet` and `/lsb/pdata` with the version header, also while the site is live; parts and the widget stay public; no cookie or another site's cookie: public routes | `src/proxy-bundle.test.ts` "owner previews a PUBLISHED bundle site" |
| 2 LOW | a client address that could not be read shared one "unknown" rate-limit bucket per host | fails closed with 503 like the form handler (the check already refuses a missing, malformed or multiple-address header; production start-up already refuses a `RENDERER_CLIENT_IP_HEADER` that is not a plain header name) | `src/bundle/widget.test.ts` |
| 3 LOW | the proxy's own `/_luran` answers and redirects carried no CSP | `default-src 'none'; frame-ancestors 'none'` on every JSON answer, rewrite and the 303/308 redirects; the valid preview-token redirect keeps the dashboard as its only frame-ancestor, still with `default-src 'none'` | `src/proxy-bundle.test.ts`, `src/proxy-primary.test.ts`, `src/proxy.test.ts` |
| 4 INFO | `PREVIEW_FRAME_ANCESTORS` went into the CSP unvalidated | must be single-space separated https origins (no path, wildcard, quote, semicolon, comma, newline); outside production loopback http origins are also accepted; an invalid value fails closed to `'none'`, and production start-up refuses to boot with one (`src/config/production-env.ts`) | `src/api/security-headers.test.ts`, `src/config/production-env.test.ts` |

Decided not to do: forbidden tags in section html in the shared contract (the backend scan covers meta refresh, iframes and forms; the contract stays as merged).

### For the dashboard stream
Tenant JavaScript shares the window with the bridge in a preview, so a tenant script can post messages to the dashboard that look like the bridge's. The dashboard must validate every `luran:ready` and `luran:select` it receives: `id` matches `^[a-z][a-z0-9-]{1,40}$`, `page` is one of the bundle's known page paths, `rect` has finite numbers, `sections` is an array of such ids; ignore anything else, and never use a message field as markup or a URL.

### Follow-ups
- `img-src` allows all of `https://res.cloudinary.com`: pin it to Luran's Cloudinary cloud (environment-configurable) so a tenant cannot load images from another account's cloud.
