# QA worker API: integration guide (backend arq job, then the owner UI)

Every body below was captured from the running worker on 2026-12-18 (`scripts/qa-server.ts` on 3120, renderer on 3117); files are in `docs/qa/captures/` (`NN-name.body`, `.status`). Long arrays are trimmed and marked `...`; no field was invented or tidied. Sites used are the showcase fixtures, never customer data. The worker is the thing the **Python backend's arq job calls**; the owner UI never talks to it directly.

## What it is
After a site is generated (or edited), the backend asks the worker to render it at phone, tablet and desktop widths and run the deterministic checks. The answer is a list of findings. **Any finding with `severity: "error"` means publish must be blocked** (`blocked: true`). Warnings are shown to the owner; `info` is for logs. A separate, optional step (the visual critique, `src/qa/critique/loop.ts`) can turn error findings plus screenshots into edit operations; it is a library call, not an HTTP endpoint yet.

## Auth and limits
| Item | Behaviour |
|---|---|
| Auth | `Authorization: Bearer <QA_TOKEN>` on every route except `GET /healthz`. Missing or wrong: `401 {"error":"unauthorized"}` |
| Targets | `renderUrl` must be https (development `*.localhost` excepted) and its host must match `QA_ALLOWED_HOSTS` (default `.localhost`); a loopback URL may only use the renderer's port |
| Concurrency | 1 job at a time by default; others wait (FIFO). More than `QA_MAX_QUEUE` (10) waiting: `429` |
| Timeout | `QA_JOB_TIMEOUT_MS` (default 120000): `504`, and the shared browser is restarted |
| Body | JSON, at most 2 MB |

## `GET /healthz` (no auth)
`200` `{"ok":true,"queued":0}`

## `POST /qa`
Request: exactly one of `renderUrl` (an already-served site) or `spec` (a SiteSpec; the worker writes a temp spec and renders it, then deletes it). Optional: `viewports` (subset of 360/768/1280, 1 to 4 ints 280..2560 accepted by the schema, but only the three defaults are rendered), `maxPages` (1 to 12, default 6), `checkExternalLinks` (bool).
```json
{ "renderUrl": "http://glow-salon.localhost:3117/", "viewports": [360], "maxPages": 2 }
```
`200` (captured with a spec that has a 404 hero button and a filename alt text; arrays trimmed; `07-blocked-spec.body`):
```json
{
  "id": "qa-mxtfkit0-g750",
  "target": "http://qa-15ac8d33.localhost:3117",
  "startedAt": "2026-12-18T20:18:18.373Z",
  "durationMs": 4677,
  "blocked": true,
  "summary": { "errors": 1, "warnings": 6, "info": 0 },
  "viewports": [
    { "viewport": { "width": 360, "height": 740, "name": "mobile" },
      "pages": [ { "slug": "", "screenshot": "/qa/qa-mxtfkit0-g750/360-home.png",
                   "metrics": { "cls": 0, "lcpMs": 1748, "fcpMs": 164, "requests": 31, "transferBytes": 760703, "imageBytes": 13595, "jsBytes": 192876, "domNodes": 404, "loadMs": 1637 },
                   "findingCount": 7,
                   "sections": [ { "id": "hero", "type": "hero", "y": 73, "h": 1081 }, { "id": "new-in", "type": "product_grid", "y": 1154, "h": 1333 }, "..." ],
                   "pageHeight": 9634 } ] },
    "..."
  ],
  "findings": [
    { "code": "QA_LINK_BROKEN", "severity": "error", "message": "A link to \"/this-page-does-not-exist\" returns 404.", "viewports": [360, 1280], "page": "", "sectionId": "hero", "selector": "div.hero__grid > ... > a.btn.btn--primary:nth-of-type(1)", "detail": { "href": "/this-page-does-not-exist", "status": 404 } },
    { "code": "QA_IMG_ALT_WEAK", "severity": "warning", "message": "An image's alt text \"IMG_20260412_0043.jpg\" does not describe it.", "viewports": [360, 1280], "page": "", "sectionId": "hero", "detail": { "src": "http://qa-15ac8d33.localhost:3117/assets/adebayo-fashion/hero.svg", "alt": "IMG_20260412_0043.jpg" } },
    { "code": "QA_TAP_TARGET_SMALL", "severity": "warning", "message": "11 tap target(s) are smaller than 44px, e.g. \"Home\" (48x20).", "viewports": [360], "page": "", "detail": { "count": 11, "example": "nav.ftr__col > ul > li:nth-of-type(1) > a", "w": 47.7, "h": 20 } },
    "..."
  ],
  "notVerified": [ "Mobile network and CPU throttling are not applied: ...", "Contrast is measured from a pixel grid ...", "External links were not probed (only internal links and anchors).", "..." ],
  "tools": { "playwright": "1.66.1", "axe": "4.14.1", "browser": "chromium" }
}
```
A clean run (`06-ok-renderurl.body`, glow-salon, one viewport) has `"summary":{"errors":0,"warnings":6,"info":1}` and `blocked` false.

### Field traps
- **`viewports` means two things.** On the report it is an array of `{viewport:{width,...}, pages:[...]}`. On a finding it is an array of widths the finding appeared at (`[360, 1280]`). Findings are merged across viewports.
- **Home page is the empty string**: `page: ""` and `slug: ""`, not `"/"` or `"home"`. Inner pages use their slug (e.g. `services`).
- **`sectionId` is optional** (absent, not null) on site-wide findings such as `QA_EDGE_GUTTER`; do not assume every finding can be pinned to a section.
- **`screenshot` is a path, not a URL**, and fetching it needs the same bearer token (`GET /qa/<id>/<file>.png`, content-type `image/png`). Screenshots live on the worker's disk only until it is cleaned; copy what you need.
- **`detail` has a different shape per code.** Treat it as diagnostic; build UI from `code`, `severity`, `message`, `sectionId`.
- `summary` counts merged findings, not per-viewport ones.
- `notVerified` lists what the checker does not cover. Show it, or a green result will read as "fully verified".

### Error responses (all captured)
| Status | Body | When |
|---|---|---|
| 401 | `{"error":"unauthorized"}` | no or wrong token |
| 400 | `{"error":"invalid request","issues":["give exactly one of renderUrl or spec"]}` | neither or both of `renderUrl`/`spec` |
| 400 | `{"error":"renderUrl host is not allowed"}` | host not allow-listed, private IP literal, or a loopback URL on a port other than the renderer's |
| 404 | `{"error":"not found"}` | unknown route or screenshot |
| 429 | `{"error":"queue full, retry later","queued":0}` | more than `QA_MAX_QUEUE` jobs waiting (captured with `QA_MAX_QUEUE=0`) |
| 502 | `{"error":"preview_unavailable","reason":"..."}` | the draft could not be shown to the worker (token refused, expired or already used, renderer unreachable, or the renderer showed the published page). Captured live: `docs/qa/captures/draft-live-check.txt`. Show "the check is not available", never a pass |
| 504 | `{"error":"qa job timed out"}` | captured live in the container (`docs/qa/captures/service-07-timeout.body`, `QA_JOB_TIMEOUT_MS=300`) |
| 500 | `{"error":"<first 200 chars of the message>"}` | unexpected failure; **not captured live** |

If the page itself cannot be loaded the response is still `200` with an **error finding** `QA_PAGE_LOAD_FAILED` (so `blocked: true`); do not treat HTTP 200 as "site is fine".

## What the backend should do
1. After generate or edit, `POST /qa` with the site's render URL (or the spec). Poll nothing: the call returns when done (typically 5 to 20 s; `504` after the timeout).
2. If `blocked`, do not publish. Show the owner the **error** findings first (`message` is written for people), with the screenshot for context.
3. Show warnings after publish or on demand ("Check my site"), never hide `notVerified`.
4. On `429` or `504` retry with backoff; do not mark the site as passing.
5. Stable `code` values (`src/qa/codes.ts`) are the contract; `message` wording may change.

## UX consequences the owner must see
- A site can be **blocked from publishing** by a finding the owner did not cause (e.g. a heading that overflows on phones). The UI must say which section and offer the fix or the visual critique, not just "check failed".
- If the visual critique edits the site, **show what changed** (the loop records a summary and ops per round) and allow undo; it may shorten text or retarget a link.

## Bundle sites (chat-first builder), added 2026-12-21
Same request, same response shape; what is new is below. **Provenance:** the findings are copied verbatim from `docs/evidence/bundle-qa/*.json`, produced by running the worker's `runQa` against bundle sites served by the renderer's own response builders (`scripts/bundle-qa-evidence.ts`). They were captured from the worker's `runQa` (not over HTTP); the same codes were then seen over the worker's HTTP endpoint against a live `next dev` renderer (`docs/evidence/bundle-qa/live-http-published.json`, status 200, same envelope as above, only the findings are new). The page hosts in `target`/`detail.file` are local test origins.

- **Two new codes.** `QA_CSP_VIOLATION` (`severity: "error"`, so it sets `blocked: true`) and `QA_UNFILLED_IMAGE_SLOT` (`severity: "warning"`, never blocks). Copy keyed on `code` needs an entry for each; an unknown code must fall back to `message` and `severity`.
- **`QA_OVERFLOW_X` now also appears with `390` in `viewports`** (a bundle site gets an extra overflow-only pass at 390px); `viewports[]` in the response still lists only 360, 768, 1280. `selector` and `sectionId` are present and name the widest element.
- **`detail.blocked` is a URL, or `inline`, or `eval`**: do not show it to an owner as is; it is for logs and for the repair prompt.
- **Field-nesting trap:** on `QA_CSP_VIOLATION` the useful fields are in `detail` (`directive`, `blocked`, `file`, `line`); there is no `selector` and no `sectionId`. `page` is the page it happened on (`""` = home).

```json
{
  "code": "QA_OVERFLOW_X",
  "severity": "error",
  "message": "The page is 55px wider than a 360px screen, so it scrolls sideways (widest: section#promo > div.wrap > div.promo-banner, 54px past the edge).",
  "viewports": [
    360,
    390
  ],
  "page": "",
  "sectionId": "promo",
  "selector": "section#promo > div.wrap > div.promo-banner",
  "detail": {
    "docScrollWidth": 415,
    "viewport": 360,
    "overshootPx": 55,
    "culprits": [
      {
        "selector": "section#promo > div.wrap > div.promo-banner",
        "sectionId": "promo",
        "overshoot": 54
      },
      {
        "selector": "section#promo > div.wrap > div.promo-banner > h2",
        "sectionId": "promo",
        "overshoot": 30
      },
      {
        "selector": "section#promo > div.wrap > div.promo-banner > p",
        "sectionId": "promo",
        "overshoot": 30
      }
    ]
  }
}
```
```json
{
  "code": "QA_UNFILLED_IMAGE_SLOT",
  "severity": "warning",
  "message": "The picture spot \"chef-portrait\" has no image bound, so a placeholder shows.",
  "viewports": [
    360,
    768,
    1280
  ],
  "page": "",
  "sectionId": "chef",
  "selector": "section#chef > div.wrap > div.chef-card > img",
  "detail": {
    "slot": "chef-portrait",
    "src": "data:image/svg+xml,%3Csvg%20xmlns%3D%22h"
  }
}
```
```json
{
  "code": "QA_CSP_VIOLATION",
  "severity": "error",
  "message": "The page's security policy blocked a img-src load: https://evil.test/pixel.png.",
  "viewports": [
    360,
    768,
    1280
  ],
  "page": "",
  "detail": {
    "directive": "img-src",
    "blocked": "https://evil.test/pixel.png",
    "source": "event"
  }
}
```
```json
{
  "code": "QA_CSP_VIOLATION",
  "severity": "error",
  "message": "The page's security policy blocked a connect-src load: https://evil.test/beacon?x=1.",
  "viewports": [
    360,
    768,
    1280
  ],
  "page": "",
  "detail": {
    "directive": "connect-src",
    "blocked": "https://evil.test/beacon?x=1",
    "source": "event",
    "file": "http://ev-seeded-csp.localhost:58667/_luran/site.850b594caf29.js",
    "line": 6
  }
}
```

## Verification table
| Behaviour | Status |
|---|---|
| `GET /healthz`, 401, both 400s, 404, 429 | verified live (captures 01 to 05, 09, 10) |
| `POST /qa` with `renderUrl` (clean) and with `spec` (blocked) | verified live (06, 07) |
| Screenshot fetch with token returns `image/png` | verified live (`08-screenshot.headers`) |
| 504 timeout shape and browser restart | **not verified live**; read from code |
| 500 shape | **not verified live** |
| Behaviour on a real public (non-localhost) URL | **not verified**: only `.localhost` targets were exercised |
| Critique loop as an HTTP endpoint | does not exist yet (library only) |
| Bundle sites: finding shapes of `QA_OVERFLOW_X` (390), `QA_UNFILLED_IMAGE_SLOT`, `QA_CSP_VIOLATION` | verified by running the worker's `runQa` on renderer-faithful sites (`docs/evidence/bundle-qa/`); over the HTTP endpoint against a live `next dev` renderer for the published overflow and CSP cases (`live-http-published.json`) |
| Bundle draft check (preview bridge as the draft marker) | verified against a stand-in that follows the renderer's cookie rules (`src/qa/bundle-qa.test.ts`); **not** against `next dev` with real preview keys |
| Gate on staging | **off** until the QA VM exists; nothing calls `POST /qa` there |

## Addendum 2026-12-24: two new finding codes (stream Q3)
`QA_MOBILE_NAV_MISSING` (`severity: "error"`, blocks) and `QA_SECTIONS_FEW` (`severity: "warning"`, does not block). Same finding shape as every other code (`code`, `severity`, `message`, `viewports`, `page`, optional `sectionId`, `selector`, `detail`). `detail` is `{links}` for the first and `{sections, min}` for the second. Verified by unit tests on hand-made page data (`src/qa/analyze.test.ts`) and by the QA worker over the four corpus sites (no new finding); NOT yet captured from a live worker run over a model-built site. Unknown codes still fall back to `severity` and `message`.

## Addendum 2026-12-24: two motion finding codes (stream Q3)
`QA_MOTION_IGNORES_REDUCED` (`severity: "warning"`) and `QA_MOTION_HIDES_CONTENT` (`severity: "warning"` for one or two blocks of invisible text, `"error"` from three, which blocks). Same finding shape as every other code. These two are copied from the worker's own report on a seeded site (`docs/evidence/bundle-qa/seeded-motion.json`, a real `runQa` run; `blocked: true`, summary `{errors: 1, warnings: 1, info: 2}`):

```json
{
  "code": "QA_MOTION_HIDES_CONTENT",
  "severity": "error",
  "message": "3 blocks of content are invisible after the page settled (for example \"Our story begins in a small kitchen in Enugu.\")",
  "viewports": [360, 768, 1280],
  "page": "",
  "sectionId": "motion",
  "selector": "section#motion > div.wrap > p.rv:nth-of-type(1)",
  "detail": { "count": 3, "samples": ["Our story begins in a small kitchen in Enugu.", "Every stew is cooked slowly, the way our mothers d", "Come hungry and leave with a full heart."] }
}
```
```json
{
  "code": "QA_MOTION_IGNORES_REDUCED",
  "severity": "warning",
  "message": "1 animation is still running with reduced motion on (for example \"spin\" on section#motion > div.wrap > div.ambient)",
  "viewports": [360, 768, 1280],
  "page": "",
  "sectionId": "motion",
  "selector": "section#motion > div.wrap > div.ambient",
  "detail": { "count": 1, "names": ["spin"] }
}
```
Read `severity`, never infer it from the code. (`samples` text is cut at 50 characters by the collector; the `selector` and the sample strings are page content: render them as text.) Verified by the worker over a seeded site; NOT yet captured over a model-built site.
