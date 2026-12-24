# SOP: the chat widget loads only on pages that place `<luran-chat>`

**What shipped (2026-12-24, branch `feature/widget-only-with-chat-part`).** A bundle page carries the widget scripts (`/_luran/widget.js`, `/_luran/widget-init.js`) only when its own HTML (section, header or footer) places `<luran-chat>`. Before, every page of a site with `widget` credentials loaded them. The backend now sends `widget` for a published bundle that places the part (luranai-api PR `feature/bundle-bound-data`, `docs/sop/site-bundle-live-data.md`).

## Why
Product call by the lead: the widget is a chat button's engine, not a floating bubble on every page. A site that places no `<luran-chat>` should load no extra script and open no connection to the chat origin.

## How
`placesChat(body)` in `src/bundle/assemble.ts` tests the assembled page body for `<luran-chat`; `shell()` adds the two script tags only when `ctx.widget && !ctx.preview && placesChat(s.body)`. The 404 page and the checkout return page follow the same rule (the return page already sets `widget: false`). The CSP, the proxy routes and the config call are unchanged: `/_luran/widget*.js` still answer for a live bundle with credentials.

## Verification
`src/bundle/assemble.test.ts` (placed on one page and not another; header or footer reaches every page; none without the part; preview never). `src/bundle/csp.test.ts` (browser test: the corpus site gets a `<luran-chat>`). `src/bundle/*.test.ts`, `proxy-bundle`, `qa/smoke` ran; lint and typecheck clean. Not run: the full suite (CI does).

## Operate / roll back
Either deploy order with the backend is safe: with the old backend `widget` is absent and nothing loads; with the new backend and the old renderer the widget loads on every page of a site that places `<luran-chat>` somewhere. Revert the PR to load it on every page again.

## Follow-ups
None known.
