# Luran Sites: master build checklist

Snapshot 2026-12-18 (spike day). Legend: `[x]` done and verified, `[ ]` not done. Stream C (edit loop) is filled in below; other streams add their own sections (keep one file).

## Module: Contract v1 and renderer production (stream RENDER)
SOP: `docs/sop/site-contract-v1.md`. API: `docs/public-api.md`. Plan: Phases 0 and 2 of the site-builder plan (gates G0, G2).

M1 contract freeze (branch `feature/site-contract-v1`, 2026-12-18):
- [x] `schema_version` + migrators + `parseSiteSpec` (v0 fixtures tested)
- [x] URL rules as portable regex patterns; closed objects; cross rules; stable error codes; safety verdict module
- [x] Shared corpus: valid / invalid / ops / migrate, generated and checked by the TS engine
- [x] ajv JSON Schema parity + Python `re` parity for URL rules
- [x] CI workflow (lint, typecheck, tests, generator drift, parity, build)
- [x] `docs/public-api.md` (draft contract for BE)
- [ ] Tag `contract-v1` (lead, on merge); CI green on a runner (Actions may be billing-blocked)

M2 renderer production (PR #4 `feature/site-renderer-production` QA fixes; PR #5 `feature/site-host-routing`, 2026-12-18):
- [x] Host routing against the public API mock; ISR + tag revalidation; 404 / suspended / unpublished pages (`docs/sop/renderer-hosting-isr-binding.md`, 29/29 live checks)
- [x] Data-bound blocks (offerings, reviews, hours, contact) + live reviews on testimonials
- [x] 20 self-hosted font pairings (`docs/sop/renderer-fonts.md`; `next/font` measured and rejected)
- [x] Variants (11 new) + new blocks `team`, `process_steps`, `logo_strip`, `location`; services list with per-item booking (`docs/sop/renderer-blocks-variants-pulse.md`)
- [x] Pulse showcase (Danfo Strength Club); Bloom stat baseline; Slate illustration contrast
- [x] SEO: metadata, canonical, OG + generated OG image, sitemap, robots, JSON-LD LocalBusiness / Product with live price (`docs/sop/renderer-seo-csp.md`)
- [x] Signed preview token + `frame-ancestors` trust model; tenant CSP (production); no console violations in 33 pages x 3 widths
- [x] Preview token hygiene: any `pt` request is `no-store` + `no-referrer`, stripped by 303, never cached (2026-12-19, `docs/sop/renderer-preview-token-hygiene.md`)
- [x] Preview hardening (2026-12-19, `docs/sop/renderer-preview-hardening.md`): preview redeemed/shown only from an iframe (`Sec-Fetch-Dest`), optional single-use `jti` (`PREVIEW_SINGLE_USE=1`, off by default, enable after the editor is checked on staging), headers pinned by tests and a 39-check live run; `history.replaceState` not needed (the server already strips the token with a 303)
- [x] Accessibility pass: axe 0 violations (99 runs), keyboard, focus, reduced motion (`docs/sop/renderer-g2-evidence.md`)
- [x] G2 evidence committed under `docs/evidence/g2/`: screenshots (4 families x 3 widths), Lighthouse mobile, safety grep
- [ ] Lighthouse performance >= 90 is stable on the 4 showcases (92-96); the generated blueprint site with remote stock images is borderline (78-90 across runs), see `docs/evidence/g2/lighthouse.md`
- [ ] CSP `script-src` without `'unsafe-inline'` (blocked by ISR; see SOP)
- [x] Form submission: `form` section + `POST /_luran/forms/{key}` against the real endpoint shape, "Report this site" footer link (2026-12-19, `docs/sop/renderer-forms-report.md`, evidence `docs/evidence/forms/`)
- [x] Signed `startedAt` for form posts (2026-12-19, `feature/form-signed-started-at`, `docs/sop/renderer-signed-started-at.md`): `GET /_luran/forms/{key}/start`, the form waits 2.5 s, smoke C2, smoke `$?` bug fixed. **Deploy after the API half; then the API flips to `enforce`**
- [ ] Form: Turnstile (`turnstileToken`) widget when a form enables it; real-API live capture once BE PR #285 is deployed
- [ ] Shared ISR cache handler before running more than one instance
- [ ] Pin GitHub Actions SHAs in `ci.yml` (done for `docker.yml`, 2026-12-19)
- [ ] Real photography for the showcases (all art is generated)

## Module: Renderer staging deploy (branch `feature/renderer-staging-deploy`, 2026-12-19)
SOP: `docs/sop/renderer-staging-deploy.md`. Runbook: `docs/runbook/renderer-staging.md`. Compose, deploy script and seed live in the API repo (`feature/renderer-staging-compose`).

- [x] Production Dockerfile (multi-stage, non-root, standalone, healthcheck, digest-pinned base) + `.dockerignore`
- [x] CI "Docker Build and Push" to GHCR (tags `sha-<short>`), with image smoke and edge rehearsal before push
- [x] Fail-closed production boot check, with unit tests and an image-level test
- [x] Widget config moved to run-time variables (one image for every environment)
- [x] `/api/health` liveness route
- [x] Edge nginx config (wildcard, TLS, client-IP overwrite, header strip, rate limits, 16 KiB cap, `/api` private)
- [x] Public staging smoke script; edge rehearsal proves forged client-IP headers never reach the API
- [x] Owner runbook (DNS, wildcard certificate, nginx, GHCR, deploy, seed, smoke, rollback)
- [ ] Owner: DNS, certificate, nginx files, GHCR login on the VPS
- [x] Renderer image PR #10 merged to `main`; image pushed to GHCR by CI
- [x] Lead: env PR `luranai-api#290` merged to `develop` (`SITES_BASE_DOMAIN`, `SITE_RENDERER_KEYS`, `SITE_RENDERER_REVALIDATE_SECRET`, `SITE_RENDERER_REVALIDATE_URL`); the owner generates nothing
- [ ] Owner: copy the three API-repo files CD did not copy (`docker-compose.renderer.yml`, `scripts/deploy_renderer_staging.sh`, `scripts/seed_staging_renderer_smoke.py`, `scripts/check_smoke_client_ip.py`) to `/opt/luran-staging` by `scp` (runbook Step 1): the API repo's CD change reaches `main` only when `develop` is promoted
- [x] No re-attach after a staging deploy: the link `luran_staging_renderer_link` is declared by compose on the API and `site_worker`; `--attach-if-exists` is a repair only (the old `luran_staging_renderer_net` is gone)
- [ ] First run of `deploy/smoke-staging.sh` against the real staging API
- [ ] Sync the API's vendored contract so the `form` section type is accepted
- [x] Single `PREVIEW_PUBLIC_KEY` verifies tokens that carry a `kid` (the API always sends one); test added (`fix/preview-single-key-any-kid`, 2026-12-19)
- [ ] Editor preview on staging: merge the fix, deploy the image, generate the key pair, lead adds the four env names, redeploy the renderer (runbook Step 9)
- [ ] Custom-domain TLS; production sites domain
  - [x] Edge files and `deploy/cert-sync.sh` written; script tests pass locally (2026-12-31, `docs/sop/site-custom-domain-certificates.md`)
  - [ ] Edge rehearsal (nginx 1.24) passes in CI
  - [ ] Owner: install on the VPS (runbook Step 10) and issue the first customer certificate

## Module: Edit loop (stream C): spike DONE, productisation open
Report: `docs/spike/c-report.md`. SOP: `docs/sop/edit-loop.md`. FE guide: `docs/fe-integration-guide-edit-api.md`.

- [x] Contract: additive `update_site` op (contact / nav / footer / chat), schema regenerated (`ca8b7e5`)
- [x] Engine `applyEditOps`: pure, atomic, strict about unknown fields, whole-spec revalidation, anchor check (`src/edit/apply.ts`)
- [x] Undo/redo history, cap 50 (`src/edit/history.ts`)
- [x] 35 unit tests (engine, history, model pipeline with a fake client): `npx tsx --test src/edit/*.test.ts`
- [x] Prompt + compact context + one repair attempt (`src/edit/prompt.ts`, `propose.ts`)
- [x] Backstops: markup/`javascript:` filter, bulk link-rewrite guard, mass-delete question, loopback/origin/token guard
- [x] API routes `/api/edit`, `/api/edit/spec`, `/api/edit/save` (dev-only by default)
- [x] Editor harness `/__editor/<slug>`: iframe preview, chat, selection chip, undo/redo, ops view, save, direct move/delete
- [x] Eval: 28 + 12 held-out instructions × 3 models, report, per-case tables
- [x] Visual proof: select → edit → undo → refusal → direct move (`docs/spike/screenshots/c-*.png`)
- [ ] Item-level array ops + stable item ids in the contract (biggest weakness found)
- [ ] Summary derived from the applied diff instead of model text
- [ ] Per-section spacing/size levers in the contract; raise `ops.max(12)`
- [ ] Strict `json_schema` output (needs per-type partial schemas instead of `props: record`)
- [ ] Tenant auth, rate limit, per-tenant spend cap in front of `/api/edit`
- [ ] Prompt caching measured; streaming / optimistic UI for p95 latency
- [ ] Image replacement (needs asset pipeline); server-side persisted edit history
- [ ] Re-run the eval on generated (stream B) sites and on a real tenant catalogue (with consent)

## Module: QA loop (stream QA): built, measured, packaged; backend wiring open
SOP: `docs/sop/qa-loop.md`. Reports: `docs/qa/seeded-defect-report.md`, `docs/qa/critique-report.md`, `docs/qa/resource-report.md`. FE/backend guide: `docs/fe-integration-guide-qa-api.md`. Draft PR: `innocent98/luran-sites#3`.

- [x] Q1 deterministic checks at 360/768/1280: overflow, clipped/overlapping text, contrast (pixel-sampled), tap targets, alt text, broken images/links, console errors, CLS, axe, perf budget; stable codes, severity, screenshots, unit tests
- [x] SSRF egress policy for browser and prober; token, host allow-list, port pinning
- [x] Q2 seeded-defect benchmark: 22 defects of 8 types on 7 sites; 123/123 detected, 75/75 blocked, 0 clean errors (author-written, read caveats)
- [x] Q3 critique loop: tiling, rubric, judge, provider interface, 2 rounds, revert guard, every round recorded; 2 OpenAI models compared (see report)
- [x] Q4 publish smoke module (tested) and resource measurement on the host and in Docker (1536m / 2 CPU)
- [x] Queue limit (429) and browser recycling in the worker
- [x] Docker measurement at `--memory=1536m --cpus=2` (`docs/qa/resource-report.md`)
- [x] Claude in the critique comparison: `claude-sonnet-5-5` on a 5-case subset, about $0.52 total (`docs/qa/critique-report.md`, `docs/qa/spend.md`)
- [x] Container image: `deploy/qa/Dockerfile` (Playwright base, non-root, read-only fs, caps dropped, 2 GB / 2 CPU, health check, token mandatory off-loopback), contract in `docs/qa/service.md`; tested on Docker Desktop
- [x] SSRF via redirects and DNS rebinding closed in the worker (2026-12-19, `fix/qa-ssrf-redirects`): manual redirects, per-hop policy, 5-hop cap, public-only connect-time lookup, cross-origin GET/HEAD fetched by the worker
- [x] QA worker never lets Chromium follow a redirect off the render origin: the render origin is fetched in Node, same-origin hops followed, off-origin ended (2026-12-19, `fix/qa-worker-draft`, re-review fix; renderer never redirects preview/QA requests to the primary host, #14)
- [x] QA worker checks the DRAFT (2026-12-19, `fix/qa-worker-draft`, `docs/sop/qa-worker-draft.md`): the worker fetches the render origin in Node (no secret, no renderer exception), token exchanged once, Chromium never follows a redirect off the render origin, `?preview=1` on every page, 502 `preview_unavailable` when the draft is not shown, https only, tokens scrubbed, two `QA_TOKEN` secrets. Companion: #14 (no primary-host redirect for a preview request)
- [ ] Network-level egress deny for the production worker (sketch in `docs/qa/service.md`, untested); worker run on a Linux production host and a real tenant domain
- [ ] Detection and critique re-measured on the 20 benchmark briefs; human raters on a sample
- [ ] Contrast over photos/gradients (currently `QA_CONTRAST_UNVERIFIABLE`, never blocks)
- [ ] Smoke `widget_config` and `form_submit` against the live backend
- [ ] Arq job in the Python backend that calls `POST /qa` and gates publish on `blocked`

## Module: Bundle renderer (stream S2 of the chat-first site builder)
Plan: `PLAN-chat-first-site-builder.md` section 4 (lead's notes folder). SOP: `docs/sop/bundle-contract.md` (T1), `docs/sop/bundle-renderer.md` (T2 to T8, with the renderer PRs). Branches `feature/bundle-contract`, `feature/bundle-renderer`.

- [x] T1 Contract and corpus (2026-12-20): `src/bundle/schema.ts` (zod, strict objects, limits, cross rules, stable `{code, path}` errors), `schema/bundle-v1.schema.json`, `fixtures/bundles/{valid,invalid}` (4 sites, 50 single-fault cases), tests, CI regenerates and diffs
- [x] T2 Assemble and serve (2026-12-20): `assembleDocument`, `/lsb` route handlers, 404 for unknown page, `bundle` + `partsHash` in the API payload and mock server
- [x] T3 CSP and headers (2026-12-20): `tenantCsp()` exact string, header tests, Playwright CSP test (Opus review by the lead pending)
- [x] T4 Parts runtime (2026-12-20): 8 elements, one minified `parts.<hash>.js`, text via `textContent` only, browser tests under the real CSP
- [x] T5 Versioned runtime pinning (2026-12-20): manifest of shipped hashes, old hashes kept, CI `check:parts`; backend records `parts_hash` per published version (follow-up)
- [x] T6 Preview and selection bridge (2026-12-20): `src/bridge/preview-bridge.ts`, served only to a signed preview; tests with a fake parent origin
- [x] Preview bridge browse mode and position-based click resolution (2026-12-24, `feature/builder-preview-nav`; SOP `docs/sop/builder-preview-nav.md`): links work while browsing; a click picks the section under the pointer even when the header has a covering layer
- [x] T7 Widget `Luran.open({prompt})` (2026-12-20): vendored widget patched; chat app must act on `luran:prefill` (follow-up); same-origin widget on bundle pages done in the PR D line below
- [x] Chat widget on bundle pages (2026-12-20, lead-approved CSP deviation): `frame-src` + `LURAN_WIDGET_CHAT_ORIGIN`, same-origin widget, config proxy; backend must send `widget` credentials
- [x] Widget loads only on pages that place `<luran-chat>` (2026-12-24, PR `feature/widget-only-with-chat-part`; SOP `docs/sop/widget-only-with-chat-part.md`); backend sends `widget` for such sites (luranai-api `feature/bundle-bound-data`)
- [x] T8 Docs, public-api bundle section, evidence screenshots (2026-12-20): `docs/evidence/bundle-renderer/`

## Module: Bundle QA (stream S7 of the chat-first site builder; T1 and T3 in this repo, T2 is the backend)
SOP: `docs/sop/bundle-qa.md`. Runbook: `docs/runbook/qa-service.md`. Branch `feature/bundle-qa`. **The QA gate stays OFF on staging until the QA VM exists (Adebayo's item).**

- [x] T1 QA worker on bundle sites (2026-12-21): published and draft (preview bridge as the draft marker), sections by `data-luran-section`, 360/768/1280 plus a 390px overflow-only pass, `QA_CSP_VIOLATION` (error) and `QA_UNFILLED_IMAGE_SLOT` (warning), overflow now measured on the layout viewport (it was invisible on emulated phones), parent/child text no longer an overlap, tests with the 4 corpus sites and 3 seeded defects, evidence in `docs/evidence/bundle-qa/`
- [x] T3 Runbook, `docs/qa/service.md` bundle section, finding-code table, SOP (2026-12-21)
- [ ] T2 Backend: map `QA_CSP_VIOLATION` (blocks) and `QA_UNFILLED_IMAGE_SLOT` (shows, does not block); unknown codes by `severity` (backend repo, separate task)
- [x] Corpus fixes (2026-12-21, `docs/sop/bundle-corpus-fixes.md`): the four corpus sites pass the QA worker clean (no error, no warning except an unfilled image slot) and the backend tree-sitter JS scan with no findings; footer/header wrappers carry their own classes, eyebrow contrast and tap targets fixed, parts reserve their height (restaurant `/visit` CLS 0.63 to below 0.1). Backend still to re-vendor `fixtures/bundles/valid/*.json` and drop `SUBSET_CONFLICTS`
- [x] Published bundle sites through `next dev` + mock API + the worker's HTTP server (2026-12-21, `docs/evidence/bundle-qa/live-http-published.json`)
- [ ] Draft route against `next dev` + mock API with real preview keys; QA run on a Linux host and a real https tenant domain (needs the QA VM)

## Module: Checkout part (stream S6b of the chat-first site builder)
SOP: `docs/sop/site-checkout-part.md`. Contract: the backend's `docs/fe-integration-guide-site-payments.md` (branch `feature/site-payments-backend`, unmerged). Branch `feature/site-checkout-part`. **The live Paystack round trip is NOT verified** (owner supplies TEST keys later).

- [x] `<luran-checkout>` cart button and drawer, cart in `localStorage["luran-cart"]`, quantities 1..50, 40-line cap, one currency, buyer form with plain errors (2026-12-21)
- [x] `POST /_luran/checkout` and `GET /_luran/checkout/status`: tenant from Host, 16 KiB cap, per-visitor limit, renderer key server to server, error mapping, no PII in logs (2026-12-21)
- [x] Redirect only to `https://checkout.paystack.com` (checked in the route and again in the browser)
- [x] Return page `/_luran/checkout/return`: pending/paid/failed/expired/mismatch, 3 s polling for 2 minutes, then "still waiting" and "Check again"; `no-referrer`, `private, no-store`, noindex (2026-12-21)
- [x] `luran-products cta=checkout` adds to cart; `luran-whatsapp` cart summary (`cart="none"` to omit); "Order on chat" through `Luran.open({prompt})`
- [x] Browser tests under the pinned CSP (no blocked request), unit and handler tests, evidence at 360 and 1280 (`docs/evidence/site-checkout-part/`); new parts hash `74966c6664c9`, older hashes kept
- [ ] Backend: allow `luran-checkout[label]` and `luran-whatsapp[cart]` in the S1 `html_rules` luran-part allowlist; keep refusing `luran-checkout-return`
- [x] Payments flag (`/_luran/checkout/config`, 60 s per host, hides the cart on `enabled:false`) and `Idempotency-Key` with `checkout_in_progress` / `idempotency_key_reused` handling, against the backend guide 4a (2026-12-21; mock only)
- [ ] Backend: confirm the real `authorization_url` host
- [ ] Live: Paystack TEST keys, real round trip (pay, return, `paid`, cart emptied), then record real captures in the backend guide
- [ ] Optional: the guide's 10-second second polling phase; refund wording for `failed`

## Module: Nav part and design-quality QA (stream Q3 of the chat-first site builder)
SOP: `docs/sop/site-nav-part.md`. Branch `feature/site-nav-part`. Backend counterpart: `feature/site-design-quality` (luranai-api).

- [x] `<luran-nav label breakpoint>`: row of links on wide screens, 44 px hamburger and a dialog drawer on phones; Escape, focus return, `aria-expanded`, `aria-current` (2026-12-24, runtime `7824a1f6a908`)
- [x] QA: `QA_MOBILE_NAV_MISSING` (error, six or more visible header links on a phone with no toggle) and `QA_SECTIONS_FEW` (warning, home page under five sections)
- [x] Sample content marker in the signed preview (`data-luran-sample`)
- [x] Corpus sites keep the clean QA bar (one more home section each)
- [x] Motion QA (2026-12-24): `QA_MOTION_IGNORES_REDUCED` (warning) and `QA_MOTION_HIDES_CONTENT` (warning, error from three hidden blocks) read from the reduced-motion browser pass; seeded fixture, unit and browser tests, evidence
- [ ] Re-vendor the corpus into the backend after merge
- [ ] Live: both new QA codes against a model-built site on staging

## Module: Old site addresses redirect (stream Q12 of the chat-first site builder)
SOP: `docs/sop/site-address-redirect.md`. Branch `feature/site-address-redirect`. Backend counterpart: `feature/site-address-rename` (luranai-api).

- [x] The `308` to the primary host carries `Cache-Control: public, max-age=60`, so renaming an address back cannot loop in a visitor's browser (2026-12-25)
- [x] Tests: header, method kept (form post), preview stays in place
- [x] Live (local): old address `308` to the new one with path and query, new `200`, released `404`, purge of `host:<old>`/`host:<new>` clears a cached `404`
- [ ] Deploy the renderer image on staging after merge

## Module: No photo credit shown to visitors (stream Q13 of the chat-first site builder)
SOP: `docs/sop/site-photo-credit-removed.md`. Branch `fix/photo-credit-on-image` (PR #36). Backend counterpart: luranai-api #338 (Pixabay first, Unsplash off by default).

- [x] The page-wide "Photos: ... on Unsplash" footer line is gone and no credit UI replaces it (no label, no hover) (2026-12-25, owner decision)
- [x] `photoCredits` still accepted and validated, ignored; old bundles render without the footer and without crashing; no schema, corpus or API change
- [x] Tests: unit (`assemble.test.ts`: page with any credits is byte-identical to the page without), real Chromium under the pinned CSP (`no-photo-credit.test.ts`); evidence `docs/evidence/photo-credit/`
- [ ] Deploy the renderer image on staging after merge
- [ ] Backend: `PIXABAY_API_KEY` on the VPS `.env` (Adebayo) before new stock photos appear

## Module: Video embeds (chat-first site builder)
SOP: `docs/sop/site-video-embeds.md`. Branch `feature/site-video`. Backend counterpart: luranai-api `feature/site-video`; dashboard `feature/site-video`.

- [x] Published and preview pages allow the Vimeo player in `frame-src` (2026-12-30; header tests, real players in a local browser)
- [ ] PR reviewed and merged
- [ ] Deploy the renderer image on staging, then play a YouTube and a Vimeo video on a real site and in the dashboard preview

## Module: Secure checkout address (shop, slice A)
SOP: `docs/sop/site-checkout-part.md` ("The cart hands over"). Branch `feature/site-secure-checkout`, not pushed.

- [x] The secure host serves only Luran's checkout, return page and stylesheet (2026-12-31, mock API)
- [x] Checkout and return pages as plain HTML forms, no script (2026-12-31, mock API)
- [x] The cart drawer asks for nothing and hands over to `checkout_url`; `?ordered=1` empties the cart; the public POST answers 410; a domain starting with `secure` stays a website (2026-12-31, mock API)
- [x] Security review, renderer findings I2, M5, M6 and the 410 wording (2026-12-31, mock API); M1 and the API findings are tracked in the API repo
- [x] Proof (A5, 2026-12-31): the API side captured from the real app (API repo); renderer screenshots and HTTP captures redone against the mock; server owner's notes in `docs/runbook/custom-domains-edge.md` section 7
- [ ] Edge rehearsal step 1c for the secure host: written, first run is CI
- [ ] Renderer and real API together on a secure host (staging, after both are deployed and shops republished)
- [ ] Deploy with the API, then republish staging sites (older published versions keep the old drawer)

## Module: Delivery, pickup and discount codes (shop, slice B)
SOP: `docs/sop/site-checkout-part.md` ("Delivery, pickup and discount codes"). Branch `feature/site-shop-delivery`, not pushed.

- [x] Every total on the checkout page from the API's quote; delivery and pickup radios, code field, "Update total" (2026-12-31, mock API)
- [x] Pay with a changed choice, code or price is drawn again (409) with the new total; order key covers choice and code (2026-12-31, mock API)
- [x] Return page shows discount and delivery (2026-12-31, mock API)
- [ ] Renderer and real API together (staging, after the API's `checkout/quote` is deployed)
- [ ] Redo the screenshots and HTTP captures in `docs/evidence/site-checkout-part/`
- [x] Review fixes: address needed for a zone delivery; no Pay button at a total of 0; `delivery_unavailable`; quote limit 30 (renderer 40) (2026-12-31, mock API)

## Module: Order tracking page (shop, slice C, task C4)
SOP: `docs/sop/site_order_tracking_page.md`. Branch `feature/site-order-stages`, not pushed.

- [x] `/_luran/order` on secure hosts only: the emailed `?t=` becomes a cookie and a clean address; read-only page with stage, items, totals; offline shops too (2026-12-31, mock API)
- [x] nginx location that keeps the token out of the error log, with rehearsal checks for both logs (2026-12-31, written)
- [ ] Edge rehearsal step 1d: first run is CI
- [ ] Renderer and real API together (staging, after the API's `orders/track` is deployed); copy the nginx locations file and reload
- [ ] SMTP provider click tracking off before order emails are switched on

## Module: Buyer sign-in and account (shop, slice D, tasks D6 and D7)
SOP: `docs/sop/site_buyer_sign_in.md`. Branch `feature/site-buyer-sign-in`, not pushed.

- [x] Sign-in by emailed link on secure hosts: opening consumes nothing, confirm by button, session cookie, cart brought back (2027-01-02, mock API)
- [x] Account page: orders with stage, details and saved addresses, sign out, sign out everywhere, delete (2027-01-02, mock API)
- [x] Checkout: optional link, required sign-in, signed-in fields, ended session; "Your account" in the cart drawer (2027-01-02, mock API)
- [x] nginx: sign-in tokens kept out of the error log; a visitor's session header removed (2027-01-02, written)
- [ ] Edge rehearsal step 1e: first run is CI
- [ ] Renderer and real API together (staging); copy both nginx files and reload
- [ ] SMTP provider click tracking off before the API flag goes on
- [ ] Republish sites after the deploy (new parts hash)
