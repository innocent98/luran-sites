# SOP: Renderer serves bundles (S2 T2 to T8)

Part of the chat-first site builder. The renderer (this repo) serves a published **bundle** (pages of sections, one css, one js, image slots: `docs/sop/bundle-contract.md`) as raw HTML under a strict CSP, next to the old spec renderer, which stays until stream S8 deletes it.

This SOP grows with the three renderer PRs. Status: **PR A (serve + CSP: T2, T3) shipped**; PR B (parts runtime, pinning: T4, T5) and PR C (preview bridge, widget, docs, evidence: T6 to T8) follow.

## PR A: serve and CSP (T2, T3)

**What shipped (2026-12-20, branch `feature/bundle-renderer`):** a published version that carries a `bundle` is served by new internal route handlers under the strict bundle CSP; a version with only a `spec` still goes through the old ISR pages. Hashed css and js files, live data endpoints for the parts, signed previews of bundle versions, a Playwright proof that the CSP stops hostile markup.

### Why
The old path is a React page whose inline flight scripts force `script-src 'unsafe-inline'`. A bundle holds AI-written html, css and js, so the page must carry no inline script at all and the browser must refuse everything the safety scan might miss. That rules out a Next page: bundle pages are raw HTML built by `assembleDocument`.

### How
| Decision | Why | Rejected |
|---|---|---|
| Route handlers `/lsb/{doc,preview,asset,data,pdata}/<host>/...` reached by proxy rewrite; `/lsb` is reserved like `/t /p /f` | a handler returns exact bytes and headers; Next pages cannot be free of inline script | one `page.tsx` for both formats |
| The proxy picks the renderer from the gate (`format: "spec" \| "bundle"`, from the by-host payload) and, for a preview, from the version itself (`previewFormat`, cached per immutable version) | the draft may be a bundle while the published version is a spec during the transition | guessing from the host |
| `tenantCsp()` is the pinned string; the old policy is renamed `specTenantCsp()` | both renderers coexist; S8 deletes the old one | changing the old policy for everyone |
| css and js are `/_luran/site.<sha256-12>.css|js`, content addressed, `immutable`. The last documents' files are also kept in a byte-bounded in-memory store keyed by host AND file | a visitor holding a page from before a publish, and a draft preview, ask for hashes that are not the published ones. Keyed by host because a 12-hex hash is 48 bits: one tenant must not be able to supply another's file | serving any hash from any host |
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
