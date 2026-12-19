# SOP: the QA worker checks the draft, not the wrong page

**What shipped (2026-12-19, branch `fix/qa-worker-draft`):** the QA worker now renders the real draft the backend names, keeps preview rendering on every crawled page, and refuses to give a verdict when it cannot see the draft. It fetches the render origin itself, in Node, so it needs no secret and no renderer exception. Companion renderer change: luran-sites PR #14 (`fix/preview-hardening`, a `?preview=1` request is never redirected to the primary host). Design and rejected alternatives: `docs/qa/service.md`, "Checking a draft".

## Why
The Opus review of the publish gate found that it checked the wrong page. The backend sends `renderUrl = https://<slug>.<sites>/?preview=1&pt=<jwt>`, but the worker opened `new URL('/', base)`, which drops the query, so `pt` and `preview` never reached the renderer. On a first publish it loaded the status page for an unpublished site; on a republish it checked the OLD published version. With the renderer's iframe-only rule (#14, `Sec-Fetch-Dest`) a headless top-level load could not have redeemed the token either. Crawled links lost the preview flag as well (`new URL(l.href).pathname`).

## Re-review fixes (2026-12-19)
Re-review (2026-12-19): the worker first used a shared-secret header (`X-Luran-Qa`) so Chromium's top-level loads would pass the renderer's iframe rule. The review showed the secret could ride a redirect to a tenant-controlled host, because Playwright routes only the first URL of a chain and Chromium follows a redirect it is handed by itself. The fix was to stop Chromium connecting to the render origin at all (the worker fetches it in Node, ends any redirect that leaves it), and that made the secret pointless: Node requests carry no `Sec-Fetch-Dest`. So the secret, `QA_RENDER_SECRET`, the renderer exception and the edge rule were removed. `report.json` on disk is scrubbed like the answer, and cross-origin non-GET requests are refused. One thing the move to Node broke and had to be restored: the renderer's form endpoints trust `Sec-Fetch-Site`, so the worker now labels page sub-requests `same-origin` (found live: `/start` answered 403 and the check hung until its timeout; covered by a test that fails without it).

## How
| Decision | Why |
|---|---|
| The worker exchanges the token itself, in Node, once per job | The token is on exactly one request (the exchange): never in a URL Chromium loads, a page, a finding or a screenshot name. Chromium's jar holds the renderer's HttpOnly cookie, nothing else derived from it. `PREVIEW_SINGLE_USE=1` is respected |
| Chromium never connects to the render origin: the worker fetches it in Node, following redirects that stay on it and ENDING one that leaves it | Re-review finding: Playwright routes only the first URL of a chain and Chromium follows a redirect it is handed by itself, so the earlier "header goes only to the render origin" claim was false the moment the renderer answered a 308 to a custom domain (SSRF past the egress policy, header sent to a tenant-controlled name). Tested with a stand-in renderer and a recording second server; the test fails on the old runner |
| Chromium never connects to the render origin: the worker fetches it in Node, following redirects that stay on it and ENDING one that leaves it | Playwright routes only the first URL of a chain and Chromium follows a redirect it is handed by itself, so a 308 from a published site with a custom domain would reach an address the egress policy never saw. Tested with a stand-in renderer and a recording second server; the test fails on the old runner |
| Every page is requested with `?preview=1`; internal links are probed as the draft | Otherwise the crawl leaves the draft after the first page, and a draft-only page looks broken |
| The page must carry `data-preview="1"`; otherwise 502 `preview_unavailable` | A verdict about the wrong page is worse than none. The backend treats 502 like 504: "QA unavailable", never "passed" |
| https only (development `*.localhost` excepted) | The preview token must not cross a network in clear |
| `pt=` and token-shaped strings are scrubbed from every answer **and from `report.json` on disk**; `target` is the origin only | A preview token is a bearer credential |
| `QA_TOKEN` accepts two comma-separated secrets | Rotation by overlap |
| Rejected: an iframe harness page, spoofing `Sec-Fetch-Dest`, letting the 303 set the cookie in Chromium | See the table in `docs/qa/service.md` |

## What's involved
| Path | Change |
|---|---|
| `src/qa/preview-session.ts` (new) | the Node-side exchange and render-origin fetch (`renderFetch`, `renderFetchFollowing`), the context cookie, `PreviewError`, `redactSecrets`, `withPreviewFlag` |
| `src/qa/runner.ts` | `preview` option; one exchange per job; the header added to render-origin requests only; `?preview=1` on every page; the draft check; probes as the draft; `target` is the origin |
| `src/qa/server.ts` | `splitRenderUrl`, https rule in `hostAllowed`, 502 for `PreviewError`, scrubbed answers (and `report.json`), two-secret `tokenOk` |
| `src/qa/link-probe.ts`, `src/qa/safe-fetch.ts` | probe headers (the draft cookie) for the trusted origin only; never replayed to another host |
| `src/qa/preview-draft.test.ts`, `src/qa/server.test.ts` | 7 + 4 new tests, real Chromium against a stand-in renderer that follows the renderer's rules |
| `scripts/qa-draft-live.ts`, `docs/qa/captures/draft-live-check.txt` | the live check against the real renderer build |

## Verification
* Tests (`tsx --test src/qa/preview-draft.test.ts src/qa/server.test.ts`): the draft is crawled with every page preview-flagged; one exchange for two viewports; Chromium never connects to the render origin (every request the stand-in sees comes from Node); page sub-requests are `Sec-Fetch-Site: same-origin`; the token is on exactly one request; a draft-only page is crawled and not reported broken; the report holds no token; a renderer that will not show the draft fails the job; a 308 to another origin is never followed (plain and draft); same-origin redirects are followed in Node up to the cap; the cookie is never replayed to another host; https and rotation rules.
* **CI limit:** the three tests that drive a real browser are skipped where no Chromium is installed (CI has none; the other tests there run), so CI proves the rules (https, token split, secrets, scrubbing, replay guard, exchange failures) but not the crawl itself. The crawl is proved by running them locally (17 pass) and by the live check below.
* **Live, real renderer** (the preview-hardening build with `PREVIEW_SINGLE_USE=1`, mock API): 9 PASS, 0 FAIL, including an unpublished site (first publish), a tampered token, another site's token, a plain published site, and a site with a primary host checked plain and as a draft. Findings seen on the glow-salon draft (one contrast error, page weight) are real findings about that sample site, not artifacts of the mechanism.
* **Not verified:** a Linux host, a real https tenant domain (the cookie there is `Secure`; the live run used `http://*.localhost`), and the backend's HTTP client on `develop` (luranai-api #301 makes a retry mint a fresh token).

## Operate / roll back
**Deploy:** merge luran-sites #14 and this PR; there is nothing new to configure. The backend's QA client must send `renderUrl` with `?preview=1&pt=` and map 502 to "unavailable". **Roll back:** revert this PR; the worker then checks the wrong page again.

## Follow-ups
* The backend QA client (`SITE_QA_URL`, not on `develop`): mint a fresh preview token per QA job and treat 502 as unavailable.
* Make the renderer's preview mode keep the chat widget and reveal animations if QA should measure those too.
