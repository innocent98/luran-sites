# QA worker as a service

What shipped: the QA worker (`src/qa/server.ts`) packaged as a container image, `deploy/qa/Dockerfile`, with a documented HTTP contract. Every response body below was captured from the **container running with the hardening flags in "Run it"** (`docs/qa/captures/service-*.body|status`), except where a row says otherwise.

## Contract
| | |
|---|---|
| `GET /healthz` | no auth. `200 {"ok":true,"queued":0}`. `queued` = jobs waiting (the running job is not counted). Used by the image's `HEALTHCHECK`. |
| `POST /qa` | auth required. Body: exactly one of `renderUrl` (string URL) or `spec` (disabled in the image), optional `viewports` (array of widths from 360, 768, 1280), `checkExternalLinks` (bool), `maxPages` (1 to 12). Returns the full `QaReport` (fields below). Blocks until the job is done (typically 5 to 20 s). |
| `GET /qa/<id>/<file>.png` | auth required. Screenshots named in the report, `image/png`. Kept in `QA_OUT_DIR` (a tmpfs in the recommended run, so lost on restart). |
| Auth | shared secret in `Authorization: Bearer <QA_TOKEN>` (constant-time compare). `QA_TOKEN` may hold two secrets, comma separated, so the backend and the worker can be rotated one after the other: add the new one, switch the backend, drop the old one. The process **refuses to start** on a non-loopback address without `QA_TOKEN`. `/healthz` is the only unauthenticated route. |

Report fields the backend needs: `blocked` (true if any error-level finding: do not publish), `summary` `{errors, warnings, info}`, `findings[]` (each: `code`, `severity`, `message`, `viewports`, `page`, `sectionId`, `detail`), `notVerified[]` (what the check could not prove: show it, never imply a clean pass beyond it), `viewports[].pages[]` (`screenshot` path, `metrics`, `sections`), `durationMs`. Full shape and finding codes: `docs/fe-integration-guide-qa-api.md`.

### Bundle sites (chat-first builder; `docs/runbook/qa-service.md`, `docs/sop/bundle-qa.md`)
The request and response shapes above are **unchanged**; the worker simply understands bundle markup. Same `renderUrl`, published or draft.
- **Sections** are found by `data-luran-section` (spec sites: `data-section-id`), so findings carry the bundle's section id in `sectionId`.
- **Sideways overflow is measured against the layout viewport** (`documentElement.clientWidth`). On an emulated phone `window.innerWidth` grows to the width of the widest content, which hid the overflow (found with the seeded fixture: a 438px-wide page reported `innerWidth` 438). It applies to every site, spec or bundle.
- **An extra 390px pass** (bundle sites, detected from the markup): overflow only, no screenshot, no axe, no link probes. It adds findings (`QA_OVERFLOW_X` with `viewports` including `390`) and nothing else; `viewports[]` in the response still lists the three fully measured widths. Override with the `overflowWidths` option of `runQa` (a library option, not a request field).
- **New finding codes, additive** (existing codes and fields untouched): `QA_CSP_VIOLATION` (error) and `QA_UNFILLED_IMAGE_SLOT` (warning). The backend gate maps **error to block**, so `QA_CSP_VIOLATION` blocks and `QA_UNFILLED_IMAGE_SLOT` is shown to the owner. A backend that keys copy off `code` needs entries for the two new codes (S7 T2).
- **CSP violations are collected while the page runs its scripts**: a `securitypolicyviolation` listener registered before any page script, plus the browser's own console lines for the same blocks (merged, one finding per blocked target). The worker's own actions (axe, the contrast style tag) run after the snapshot and are never counted.
- A parent's text box is no longer reported as overlapping its own inline child (`<h1>I build <span>fast</span> software</h1>` was an `error` before).

### Real responses (container)
Clean render, trimmed (`service-06-ok-trimmed.body`; the full body is about 12 kB with section geometry):
```json
{ "id": "qa-mxtjc3do-kuv7", "target": "http://glow-salon.localhost:3117/", "durationMs": 5387,
  "summary": { "errors": 0, "warnings": 0, "info": 1 }, "blocked": false,
  "findings": [ { "code": "QA_CONTRAST_UNVERIFIABLE", "severity": "info", "viewports": [360], "page": "", "sectionId": "work",
                  "message": "Contrast of 3 text item(s) over a photo or gradient could not be measured." } ] }
```
(Request was `{"renderUrl":"http://glow-salon.localhost:3117/","viewports":[360],"maxPages":2}`; 6.1 s wall including the HTTP round trip.)

| Status | Body (verbatim) | When | Backend action |
|---|---|---|---|
| 200 | the report | job finished | read `blocked`; store the report |
| 400 | `{"error":"invalid request","issues":["give exactly one of renderUrl or spec"]}` | bad body | programmer error; do not retry |
| 400 | `{"error":"renderUrl host is not allowed"}` | host not in `QA_ALLOWED_HOSTS` (also any IP literal such as 169.254.169.254) | do not retry |
| 400 | `{"error":"spec mode is disabled on this worker; send renderUrl"}` | `spec` sent to the image | send `renderUrl` |
| 401 | `{"error":"unauthorized"}` | missing or wrong token | fix config |
| 404 | `{"error":"not found"}` | unknown route or screenshot | |
| 400 | `{"error":"renderUrl asks for a preview but carries no pt"}` (or `more than one pt`) | a draft URL without its token; refused rather than silently checking the published site | fix the caller |
| 502 | `{"error":"preview_unavailable","reason":"the renderer did not show the draft for \"/\" ..."}` | the draft could not be shown to the worker: bad, expired, other site's or already used token; renderer unreachable; or the renderer answered the published page. **Captured live** (`docs/qa/captures/draft-live-check.txt`) | treat exactly like 504: "QA unavailable", never "passed"; mint a new preview token before a retry |
| 429 | `{"error":"queue full, retry later","queued":0}` (captured with `QA_MAX_QUEUE=0`, so `queued` was 0; in normal operation it equals the limit) | more than `QA_MAX_QUEUE` jobs waiting | retry with backoff (2 s, 4 s, 8 s) |
| 504 | `{"error":"qa job timed out"}` (captured with `QA_JOB_TIMEOUT_MS=300`) | job exceeded `QA_JOB_TIMEOUT_MS`; the shared browser is restarted | retry once; if it repeats, mark the site "QA unavailable", never "passed" |
| 500 | `{"error":"<first 200 chars>"}` | unexpected failure. **Not captured live.** | treat like 504 |

## Environment
| Variable | Image default | Meaning |
|---|---|---|
| `QA_TOKEN` | none, **required** | shared secret for `Authorization: Bearer`; two, comma separated, are accepted during a rotation |
| `QA_HOST` / `QA_PORT` | `0.0.0.0` / `3120` | listen address (loopback outside containers) |
| `QA_ALLOWED_HOSTS` | `.localhost` | comma list of host suffixes a `renderUrl` may use (**https only**, except a development `*.localhost` URL, so a preview token never crosses a network in clear). **Set to the real tenant domain** (for example `.luran.site`), or the worker rejects everything |
| `QA_ALLOWED_LOCAL_PORTS` / `QA_RENDER_PORT` | `3110` | only for `*.localhost` targets in development |
| `QA_CONCURRENCY` | `1` | jobs at once; **keep 1** (resource report) |
| `QA_JOB_TIMEOUT_MS` | `60000` | per-job timeout (measured 20 s for 3 pages; 6 pages about 40 s) |
| `QA_MAX_QUEUE` | `10` | waiting jobs before 429 |
| `QA_RECYCLE_AFTER_JOBS` | `50` | relaunch Chromium after N jobs |
| `QA_ALLOW_SPEC` | `0` | `spec` mode writes a temp spec for a renderer on the same machine; meaningless in the image |
| `QA_NO_SANDBOX` | unset | set to `1` only if Chromium cannot start its sandbox on the host kernel |
| `QA_HOST_RULES`, `QA_LOOPBACK_HOST` | unset | development only: map `*.localhost` to the Docker host |

## Run it
```bash
docker build -f deploy/qa/Dockerfile -t luran-qa:local .          # 3.7 GB (the Playwright base image is 3.6 GB)
docker run -d --name luran-qa --memory=2g --memory-swap=2g --cpus=2 --pids-limit=512 \
  --read-only --tmpfs /tmp:size=256m --tmpfs /home/pwuser:size=128m,uid=1001 --tmpfs /var/qa/out:size=512m,uid=1001 \
  --cap-drop=ALL --security-opt=no-new-privileges \
  -p 127.0.0.1:3120:3120 -e QA_TOKEN="$QA_TOKEN" -e QA_ALLOWED_HOSTS=".luran.site" luran-qa:local
```
Verified on Docker Desktop (the container ran healthy; 2 jobs of 2 viewports x 3 pages took 9.6 s and 8.8 s; **memory 280 to 300 MB at rest after a job, 535 MB peak seen by `docker stats`**, 108 processes): non-root (`pwuser`, uid 1001), read-only root filesystem, all capabilities dropped, memory 2 GB with swap off, 2 CPUs, a 512-process limit, a health check, and **Chromium's own sandbox enabled** (it started fine with `--cap-drop=ALL` and the default seccomp profile here). **Not verified:** a Linux production host. If its kernel or seccomp profile blocks unprivileged user namespaces Chromium will fail to start with a clear error; then pass Playwright's seccomp profile (`--security-opt seccomp=seccomp_profile.json`) or, as a last resort, `-e QA_NO_SANDBOX=1`, which weakens isolation from hostile pages.

## Network rules ("no outbound access except the target")
Two layers. **The network layer below is still required in production**: the worker-level layer reduces the risk, it does not replace a firewall.

**1. In the worker (tested):** `src/qa/net-policy.ts` and `src/qa/safe-fetch.ts`.
- Every cross-origin GET/HEAD the page makes (images, fonts, scripts, iframes, XHR) is fetched **by the worker in Node**, not by Chromium (`ctx.route` in `src/qa/runner.ts`), and handed to the page. Chromium therefore never opens a socket to a tenant-influenced host.
- That fetch **never follows redirects automatically** (the earlier `route.fetch()` did, which let a public host 30x the worker to an internal address after only the first URL had been checked). Each redirect is read, resolved against the current URL, and **re-checked as a new request**: scheme, credentials, host. At most 5 hops (`DEFAULT_MAX_HOPS`), then it gives up; the page sees a blocked request.
- A hop is allowed only if it is http(s), carries no credentials, and its host is a public IP literal or a name whose every resolved address is public. Private, loopback, link-local (cloud metadata), CGNAT, multicast, reserved and non-global IPv6 ranges are refused, including IPv4-mapped IPv6 and 6to4; decimal, octal and hex spellings of an address are normalised by the URL parser before the check; names are lower-cased and a trailing dot is stripped; `localhost`, `*.localhost`, `*.internal` and `*.local` are refused by name.
- **DNS-rebinding pin:** the connection uses `publicOnlyLookup`, which resolves the name and vets all returned addresses in the same call the socket then connects with, so there is no second, unchecked resolution between check and connect. A name that answers public to the policy and private to the socket is refused at connect time (unit-tested).
- Methods other than GET/HEAD (for example a tenant script POSTing to an analytics host) are policy-checked per request but still connect from Chromium, so they are **not** pinned.
- The link prober (`src/qa/link-probe.ts`) reads only the status of each URL and does not follow redirects, so a redirect target is never requested.
- Tests: `src/qa/safe-fetch.test.ts` (16 cases: redirect to 127.0.0.1, 169.254.169.254, `[::1]`, 10/8, 172.16/12, 192.168/16, fd00::/8, IPv4-mapped IPv6, a hostname resolving to a private address, decimal/hex/octal/short/trailing-dot/mixed-case spellings, non-http schemes, credentials, a chain over the cap, DNS rebinding), `src/qa/runner-egress.test.ts` (reproduces the old hole: it fails on the previous `route.fetch()` code, where the internal server receives the request), `src/qa/net-policy.test.ts`.

**What remains unmitigated at this layer:** (a) (closed 2026-12-19) non-GET requests to another origin are now refused instead of being sent by Chromium, because Chromium follows a 307/308 on them by itself; (b) the render origin under test is trusted by definition; a redirect from it to another host is not followed (point 3 under "Checking a draft"), but a tenant able to run services behind the render host itself is out of scope; (c) each Node-side fetch buffers up to 15 MB and is cut at an overall 30 s deadline across all hops (a trickling response cannot hold a job); (d) Chromium resolves names for `*.localhost`-style test origins itself; (e) a Linux production host has not been tested.

**2. At the network (required, NOT tested here):** deny the container egress to private ranges on the host, so a bug in layer 1 or a request that bypasses it still cannot reach internal services. Sketch for a Linux Docker host (put the QA container on its own bridge network, `docker network create --subnet 172.30.0.0/24 qa-net`, run with `--network qa-net`):
```bash
for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 127.0.0.0/8; do
  iptables -I DOCKER-USER -s 172.30.0.0/24 -d "$net" -j DROP
done
iptables -I DOCKER-USER -s 172.30.0.0/24 -d <renderer private address, if any> -j ACCEPT   # inserted last = evaluated first
```
(Also block the IPv6 equivalents with `ip6tables`, and block the cloud metadata address `169.254.169.254` explicitly if the provider routes it differently.) Allowing only the renderer's own address is the strict form; the worker still needs public egress for tenant image CDNs and, if `checkExternalLinks` is on, for the tenants' external links, so a full allow-list by hostname is not possible without a proxy.

## Checking a draft (what the publish gate sends)
The backend sends the draft's own preview URL: `renderUrl = https://<slug>.<sites domain>/?preview=1&pt=<signed preview token>` (the same kind of token the editor's iframe uses). Before this change the worker threw the query away (`new URL('/', base)`), so a first publish was checked against the "not published yet" status page and a republish against the OLD published version. And with the iframe-only rule (`Sec-Fetch-Dest`, renderer preview hardening) a headless top-level load could not have redeemed the token anyway.

**Design, in the order things happen (`src/qa/preview-session.ts`, `src/qa/runner.ts`, `src/qa/server.ts`):**
1. `server.ts` splits the URL: the **origin** is what gets tested, the **token** is kept apart. `preview=1` without a token, or two tokens, is a 400. A non-https URL is refused, except a development `*.localhost` one.
2. **The worker, not Chromium, exchanges the token, once per job**, with a Node request to the render origin (`GET /?preview=1&pt=...`, redirects not followed). A Node request carries no `Sec-Fetch-Dest`, which the renderer's iframe rule lets through like any non-browser client, so no secret or special header is involved. The `luran_pv` cookie from the 303 is put in each viewport's browser context. So the token is on exactly one request, the Node-side exchange: it is never in a URL Chromium loads, a page, a finding, a screenshot name or the report (the renderer keeps the cookie value in Chromium's jar as an HttpOnly cookie, which is the only place the browser holds anything derived from it), and `PREVIEW_SINGLE_USE=1` is respected (one exchange per job, not one per viewport).
3. **Chromium never connects to the render origin; the worker fetches it, in Node, one hop at a time** (`ctx.route` -> `renderFetchFollowing`), and hands the answer to the page (`route.fulfill`), with the preview cookie. Sub-requests of the page are sent as `Sec-Fetch-Site: same-origin`, which is what Chromium would have said and what the renderer's own endpoints (the form's `/start` and submit) require; navigations carry no `Sec-Fetch-*` at all. **Redirects:** Playwright only routes the FIRST URL of a request chain, and Chromium follows a redirect it is handed (a `route.fulfill` of a 3xx, or a redirect on a `route.fallback`) by itself, without asking the handler again and with no egress policy. So the worker follows redirects that stay on the render origin itself (at most 5, headers re-derived for each hop), and a redirect that **leaves** the render origin is neither followed nor handed to the browser: the request is aborted, nothing is sent to the new address, and the page-load finding says which origin the site redirects to. This is what happens for a published site with a custom domain (the renderer's primary-host 308) when it is checked as a plain URL. The renderer never sends that 308 for a request with `?preview=1` (luran-sites PR #14), so a draft check is not affected. Cross-origin GET/HEAD go through `safeFetch`; other cross-origin methods are refused. Tested with a stand-in renderer that answers 308 to a second server that records what it receives (`src/qa/preview-draft.test.ts`): the second server gets nothing. The same test fails on the previous runner, where Chromium followed the redirect itself. Not tested: a redirect chain longer than the cap against a real renderer.
4. **Every crawled page is requested with `?preview=1`**, and internal links are probed as the draft too (cookie, `?preview=1`), so a link to a page that exists only in the draft is not reported broken.
5. **The page must prove it is a draft**: `data-preview="1"` on a spec site, or, on a bundle site, the preview bridge script (`<script src="/_luran/preview-bridge.js">`, which only a cookie-gated draft loads; `src/bundle/assemble.ts`). If the renderer answered the published page or a status page, the job fails with 502 `preview_unavailable`. A verdict about the wrong page is worse than none.
6. Everything the worker answers is scrubbed of `pt=` values and anything shaped like a token.

**Why this and not the alternatives**
| Option | Verdict |
|---|---|
| Load the preview URL in Chromium and let the 303 set the cookie | Does not work alone: the first load is `Sec-Fetch-Dest: document`, which the renderer refuses. It also puts the token in Chromium's request log and in findings |
| An iframe harness page (the worker serves a page that frames the preview) | Satisfies the iframe rule, but every measurement (viewport units, fixed elements, screenshots, axe, scroll) would run inside a nested frame of a worker-controlled page, which changes what is measured, and the harness origin would have to be in `PREVIEW_FRAME_ANCESTORS` |
| Spoof `Sec-Fetch-Dest: iframe` from the worker | Fragile (the browser owns that header), and it teaches the renderer to trust a header the worker invents |
| A shared-secret header (`X-Luran-Qa`) that lifts the iframe rule | Built first, then removed (2026-12-19): once the worker fetches the render origin from Node there is no `Sec-Fetch-Dest` to lift, so the secret protected nothing and was one more thing to leak, rotate and strip at the edge |

**Chromium and tenant hosts (the core property).** Chromium no longer opens a connection to the render origin either: the worker fetches it in Node (public-only DNS lookup pinned to the connection, https required except for development `*.localhost`), and everything else on the page (images, fonts, scripts, links, redirects) was already fetched by `safeFetch` or refused. The one remaining way Chromium could reach a new address by itself is a redirect, which the worker now ends (point 3). The render origin is still trusted by definition (point (b) under "What remains unmitigated"), and the design adds no destination: the origin is accepted by `hostAllowed` first (an allow-listed suffix, https, no credentials, never an IP literal).


**Renderer side (the luran-sites preview-hardening PR, #14):** nothing to configure for the worker. The renderer's iframe rule stays exactly as it was, a valid token is still required, and a `?preview=1` request is never redirected to the primary host.
**Verified live** (`docs/qa/captures/draft-live-check.txt`, produced by `scripts/qa-draft-live.ts`): the worker's real HTTP server against the real renderer build with `PREVIEW_SINGLE_USE=1`: a published site's draft URL, an UNPUBLISHED site's draft URL (first publish), a tampered token, another site's token, a plain published URL (including the form's `/start` request, which the renderer refuses without `Sec-Fetch-Site`), a published site with a primary host (the 308 is not followed and the finding names where it points) and the draft of that same site (served in place): 9 cases. **Not verified:** a Linux host, a real tenant domain over https (the live run used `http://*.localhost`, where the cookie is not `Secure`).

**The report says what it looked at:** `notVerified` carries "This is the draft in the editor's preview mode: the chat widget is not injected and scroll-reveal animations are off", because the preview renders the same blocks but not the widget or the reveal animation.

## How the Python arq job calls it
```python
import asyncio, httpx, os

QA_URL = os.environ["QA_WORKER_URL"]            # e.g. http://qa-worker:3120 on the private network
HEADERS = {"Authorization": f"Bearer {os.environ['QA_WORKER_TOKEN']}"}

async def run_qa(render_url: str) -> dict:
    async with httpx.AsyncClient(timeout=75.0) as c:        # worker timeout is 60 s: always wait longer than the worker
        for delay in (0, 2, 4, 8):                           # 429 or 504: back off, at most 3 retries
            if delay:
                await asyncio.sleep(delay)
            r = await c.post(f"{QA_URL}/qa", headers=HEADERS, json={"renderUrl": render_url, "viewports": [360, 768, 1280]})
            if r.status_code == 200:
                return r.json()
            if r.status_code not in (429, 504, 502):   # 502 = the draft could not be shown (new token needed): also "unavailable"
                r.raise_for_status()
        raise QaUnavailable(render_url)                      # leave the site unpublished-by-QA; never treat as "passed"
```
Rules for the job: send the **public render URL** of the site (not a spec); store `report` with the version being published; **`blocked: true` stops publishing** (show the findings to the owner or feed them to the edit loop, `docs/qa/critique-report.md`); `QaUnavailable` is a separate state from "failed" and from "passed". Run one job per worker at a time; scale with more containers. Memory guidance and sizing: `docs/qa/resource-report.md`.

## What was not tested
- A Linux production host (kernel, seccomp, userns, the iptables sketch).
- A real tenant domain: all runs targeted the local renderer through a host-resolver rule. TLS to a real `https://*.luran.site` origin was not exercised.
- Many consecutive jobs in the container (two were run; browser recycling is unit-tested only).
- The 500 response.
