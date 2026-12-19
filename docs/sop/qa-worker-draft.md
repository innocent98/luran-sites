# SOP: the QA worker checks the draft, not the wrong page

**What shipped (2026-12-19, branch `fix/qa-worker-draft`):** the QA worker now renders the real draft the backend names, keeps preview rendering on every crawled page, and refuses to give a verdict when it cannot see the draft. Renderer half (the shared-secret exception): luran-sites PR #14 (`fix/preview-hardening`). Design and rejected alternatives: `docs/qa/service.md`, "Checking a draft".

## Why
The Opus review of the publish gate found that it checked the wrong page. The backend sends `renderUrl = https://<slug>.<sites>/?preview=1&pt=<jwt>`, but the worker opened `new URL('/', base)`, which drops the query, so `pt` and `preview` never reached the renderer. On a first publish it loaded the status page for an unpublished site; on a republish it checked the OLD published version. With the renderer's iframe-only rule (#14, `Sec-Fetch-Dest`) a headless top-level load could not have redeemed the token either. Crawled links lost the preview flag as well (`new URL(l.href).pathname`).

## Re-review fixes (2026-12-19)
The claim "the secret goes only to the render origin" was false on a redirect, and the fix is in three places: (a) luran-sites #14, the renderer never redirects a `?preview=1` or `X-Luran-Qa` request to the primary host; (b) here, the worker fetches the render origin itself and ends any redirect that leaves it; (c) the edge blanks `X-Luran-Qa` except for the worker's address. Also: `report.json` on disk is scrubbed like the answer, and the docs no longer say Chromium "never sees" the token (it holds the renderer's HttpOnly cookie). **Simplification available:** because Node requests carry no `Sec-Fetch-Dest`, the secret is now a safety net, not a requirement; removing it (and `QA_RENDER_SECRET` on both sides, and the #14 exception) would be a smaller system. Left in place pending a decision.

## How
| Decision | Why |
|---|---|
| The worker exchanges the token itself, in Node, once per job | The token is on exactly one request (the exchange): never in a URL Chromium loads, a page, a finding or a screenshot name. Chromium's jar holds the renderer's HttpOnly cookie, nothing else derived from it. `PREVIEW_SINGLE_USE=1` is respected |
| Chromium never connects to the render origin: the worker fetches it in Node, following redirects that stay on it and ENDING one that leaves it | Re-review finding: Playwright routes only the first URL of a chain and Chromium follows a redirect it is handed by itself, so the earlier "header goes only to the render origin" claim was false the moment the renderer answered a 308 to a custom domain (SSRF past the egress policy, header sent to a tenant-controlled name). Tested with a stand-in renderer and a recording second server; the test fails on the old runner |
| A shared-secret header `X-Luran-Qa` on page loads of the render origin that carry `?preview=1` | The renderer cannot be told "this is an iframe" by the browser; the secret lifts only that rule and a valid token is still required |
| Every page is requested with `?preview=1`; internal links are probed as the draft | Otherwise the crawl leaves the draft after the first page, and a draft-only page looks broken |
| The page must carry `data-preview="1"`; otherwise 502 `preview_unavailable` | A verdict about the wrong page is worse than none. The backend treats 502 like 504: "QA unavailable", never "passed" |
| https only (development `*.localhost` excepted) | The token and the secret must not cross a network in clear |
| `pt=` and token-shaped strings are scrubbed from every answer **and from `report.json` on disk**; `target` is the origin only | A preview token is a bearer credential |
| `QA_TOKEN` accepts two comma-separated secrets | Rotation by overlap |
| Rejected: an iframe harness page, spoofing `Sec-Fetch-Dest`, letting the 303 set the cookie in Chromium | See the table in `docs/qa/service.md` |

## What's involved
| Path | Change |
|---|---|
| `src/qa/preview-session.ts` (new) | the Node-side exchange, the secret header, the context cookie, `PreviewError`, `redactSecrets`, `withPreviewFlag` |
| `src/qa/runner.ts` | `preview` option; one exchange per job; the header added to render-origin requests only; `?preview=1` on every page; the draft check; probes as the draft; `target` is the origin |
| `src/qa/server.ts` | `splitRenderUrl`, https rule in `hostAllowed`, 502 for `PreviewError`, scrubbed answers, `QA_RENDER_SECRET`, two-secret `tokenOk` |
| `src/qa/link-probe.ts`, `src/qa/safe-fetch.ts` | probe headers for the trusted origin only; `x-luran-qa` is never replayed to another host |
| `src/qa/preview-draft.test.ts`, `src/qa/server.test.ts` | 7 + 4 new tests, real Chromium against a stand-in renderer that follows the renderer's rules |
| `scripts/qa-draft-live.ts`, `docs/qa/captures/draft-live-check.txt` | the live check against the real renderer build |

## Verification
* Tests (`tsx --test src/qa/preview-draft.test.ts src/qa/server.test.ts`): the draft is crawled with every page preview-flagged; one exchange for two viewports; every top-level load carries the secret and cookie; Chromium's requests never contain `pt=`; a draft-only page is crawled and not reported broken; the report holds no token; a renderer that will not show the draft fails the job; the secret and cookie are never replayed to another host; https and rotation rules.
* **CI limit:** the three tests that drive a real browser are skipped where no Chromium is installed (CI has none; the other tests there run), so CI proves the rules (https, token split, secrets, scrubbing, replay guard, exchange failures) but not the crawl itself. The crawl is proved by running them locally (17 pass) and by the live check below.
* **Live, real renderer** (the preview-hardening build with `PREVIEW_SINGLE_USE=1` and a real `QA_RENDER_SECRET`, mock API): 8 PASS, 0 FAIL, including an unpublished site (first publish), no secret, a tampered token and another site's token. Findings seen on the glow-salon draft (one contrast error, page weight) are real findings about that sample site, not artifacts of the mechanism.
* **Not verified:** the production edge rule for `X-Luran-Qa`, a Linux host, a real https tenant domain (the cookie there is `Secure`; the live run used `http://*.localhost`), live rotation of the secrets, and the backend's HTTP client (not on `develop`).

## Operate / roll back
**Deploy:** merge the luran-sites preview-hardening PR (#14) and this PR together, set the **same** `QA_RENDER_SECRET` (24+ random characters) on the renderer and the worker, add the edge rule, and make sure the backend's QA client sends `renderUrl` with `?preview=1&pt=` and maps 502 to "unavailable". Without the secret on the worker a draft URL answers 502 (fail closed). **Roll back:** unset `QA_RENDER_SECRET` on the renderer to remove the exception; the worker then answers 502 for drafts.

## Follow-ups
* The backend QA client (`SITE_QA_URL`, not on `develop`): mint a fresh preview token per QA job and treat 502 as unavailable.
* Make the renderer's preview mode keep the chat widget and reveal animations if QA should measure those too.
