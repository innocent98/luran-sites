# Preview bridge: browse mode and click resolution

**What shipped.** Two changes to the dashboard preview bridge (`src/bridge/preview-bridge.ts`, built into `public/parts/preview-bridge.js`):

1. `luran:mode` (dashboard to page): `{ mode: "select" | "browse" }`. In `select` (the default, as before) a click is swallowed and reported as `luran:select`. In `browse` the bridge leaves every click alone, so links work and the customer can walk through the site's pages like a visitor. The page reached is a new document and sends `luran:ready` again with its own `page`; the dashboard answers with the mode, because a new document starts in `select`. While browsing, the section hover outline is off (`html[data-luran-mode="browse"]`).
2. Click resolution by position. A click was assigned to `target.closest("[data-luran-section]")`. An element that sits inside the layout header but outside the header's own box (a fixed or absolutely placed layer: a menu panel, a veil, a badge) made every click on the page report the header. A section now counts only if its box holds the pointer; otherwise `document.elementsFromPoint` is walked, front to back, for the first section that does. A keyboard click (no pointer position) keeps the nearest section.

**Why.** Adebayo's feedback of 2026-12-24 (stream Q4): links in the preview did not move between pages (every click in the header and footer was swallowed as a selection), and click-to-select picked the site header whatever he clicked.

**Files.** `src/bridge/preview-bridge.ts`, `public/parts/preview-bridge.js` (rebuilt with `npm run build:parts`; `check:parts` stays green), `src/bridge/preview-bridge.browser.test.ts`.

**Verification.** Browser tests with a fake parent origin: browse mode follows a header link, announces the new page and posts no selection; select mode again picks a section; with a header that carries a `position: fixed; inset: 0` layer, a click on the first section reports that section (this test fails against the previous bridge). Typecheck, lint and `check:parts` clean. Not verified: a real LLM-built site on staging (the cause of the header-only picks there was not reproduced; the layer case above is the one found by reading the markup and CSS the engine is told to write).

**Operate / roll back.** Needs the renderer image deployed on the VPS (`deploy_renderer_staging.sh`). A renderer without it ignores `luran:mode`: the dashboard then ignores `luran:select` while the customer is in Browse, and the page tabs still work, so the dashboard release does not depend on this one. Revert the PR to go back; nothing is stored.

**Follow-ups.** The dashboard side is `innocent98/luran-dashboard` `feature/builder-ux`. If the header-only picks continue after deploy, capture the staging page's DOM at the click point (`document.elementsFromPoint`).
