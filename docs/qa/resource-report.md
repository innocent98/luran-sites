# QA worker: what Chromium costs, and where to run it (Q4)

**Measured on this Mac only (macOS arm64, 8 cores, 16 GB, Node 24, Chromium headless shell 1248), not inside a container.** The container run (`--memory=1536m --cpus=2` on a Playwright image) was NOT done: no Playwright image is cached locally, pulling one is a 1.5 to 2 GB download, and I asked the lead for the go-ahead and had no answer when I measured. The exact command is in "Re-measure in Docker" below; until that is run, treat the memory limits here as an estimate.

## Numbers
Workload: `gen-adebayo-fashion` (3 pages), one shared Chromium per worker process, third-party photos replayed from a local cache (so wall time is a lower bound: real photo hosts add network time). Harness: `scripts/qa-resource.ts` (sums RSS of the whole process tree every 120 ms; CPU from `/usr/bin/time -l`), 2 repetitions each. Raw data: `docs/qa/resource/host-macos.json`. (The publish scenario's HTTP fetches in that run went to the wrong virtual host because of a harness bug fixed afterwards; they are about 50 ms of work, so the figures stand, but the pass/fail output of that run was not used.) **The machine was shared**: load average was 3 to 7 during the runs (other sessions), so wall times are pessimistic and noisy; CPU-seconds are the steadier figure.

| Workload | Concurrency | Wall per run | CPU-seconds per run | Peak RSS (whole tree) |
|---|---|---|---|---|
| **Generate QA** (3 viewports x 3 pages, screenshots, pixel contrast, axe, link probe), cold start incl. Chromium launch | 1 | 17.6 s | 13.3 | **0.95 GB** |
| same, browser already warm (3 runs back to back) | 1 | 17.3 s | 12.9 | **1.10 GB** |
| same | 2 | 18.0 s (cold) / 17.6 s (warm) | 14.2 / 13.3 | **1.95 GB / 2.12 GB** |
| **Publish check** (smoke + 360px mobile budget, no screenshots/axe/pixel pass) | 1 | 4.4 s cold / 4.1 s warm | 2.5 / 1.9 | **0.65 / 0.68 GB** |
| same | 2 | 5.2 s / 4.2 s | 3.1 / 2.2 | **1.20 / 1.28 GB** |

Reading it:
- **Memory is the constraint, not CPU.** One generate-QA is about 13 CPU-seconds spread over 17 s (roughly 0.8 of a core). Two at once finish in the same wall time on an 8-core Mac, so CPU scales; memory simply doubles (about 1 GB per concurrent job).
- macOS `ps` RSS counts shared Chromium pages once per process, so **it overstates** what a Linux cgroup would charge. Expect the container figure to be lower, perhaps 0.7 to 0.9 GB per job, but I have not measured that.
- Peak grew about 150 MB between the cold run and three warm runs back to back: no runaway leak seen over 3 runs; not tested over hundreds. The server should recycle the browser (see below).
- Cost per run: generate-QA is about 13 CPU-seconds, so 1,000 sites a day is about 3.6 CPU-hours a day; the vision critique adds LLM cost, not compute (see `docs/qa/critique-report.md`).

## Recommendation
| Question | Recommendation | Why |
|---|---|---|
| VPS slice or separate VM? | **A separate small VM (2 vCPU, 4 GB) for the QA worker**, or a cgroup-limited container on the existing VPS only if that VPS has at least 3 GB genuinely free. | One job peaks above 1 GB and Chromium spikes in bursts. Sharing a memory-tight VPS with the API risks the OOM killer picking the API. A separate VM also gives a clean network boundary for the egress rule below. |
| Queue concurrency | **1 per worker process**, scale by adding workers. 2 only on a 4 GB box with the memory limit below. | 2 concurrent jobs peaked at 2.1 GB on the host; a 1.5 GB limit would kill them. |
| Memory limit | **2 GB per worker** at concurrency 1 (`--memory=2g --memory-swap=2g`), 3.5 GB at concurrency 2. Do NOT use 1.5 GB until the Docker measurement shows otherwise (host peak was 1.10 GB at concurrency 1 before any cgroup saving). | Headroom for a heavy site; swap off so a runaway job dies fast. |
| CPU | **2 vCPUs** is plenty at concurrency 1; the job is about 0.8 core on average. | |
| Timeouts | Per job **60 s for generate-QA** (measured 17 s for a 3-page site; a 6-page site is about 35 s) and **20 s for the publish check** (measured 4 s); per-page navigation 30 s (already in the runner). The server default today is 120 s (`QA_JOB_TIMEOUT_MS`); tighten it. | A job that blows 3x its measured time is stuck, not slow. |
| Browser lifetime | Recycle the browser every 50 jobs or when RSS passes 1.5 GB; one browser, a fresh context per page (the runner already does this). | Bounds slow growth. |
| Queue depth | Reject with 429 when more than 10 jobs are waiting; the caller (the backend arq job) retries with backoff. | At 17 s a job, 10 waiting is about 3 minutes. |

## Deployment: network rules the worker needs (security)
The worker renders pages that **tenants control** (their own images and links), so it is an SSRF target. The code blocks private and loopback ranges in the browser and the link prober (`src/qa/net-policy.ts`), but a browser's own DNS lookup can still be raced (rebinding) between the check and the fetch. **Production must also deny the worker VM or container egress to private ranges at the network level**: RFC1918 (10/8, 172.16/12, 192.168/16), 169.254.0.0/16 (cloud metadata), 127/8 and `::1`, fc00::/7, fe80::/10, and the host's own addresses, allowing only the renderer's address and the public internet. Put the bearer `QA_TOKEN` in the environment of the backend only.

## Re-measure in Docker (one command, when the image is available)
```bash
docker pull mcr.microsoft.com/playwright:v1.66.1-noble   # about 1.5-2 GB, official Microsoft registry
docker run --rm --memory=1536m --cpus=2 -v "$PWD":/app -w /app \
  -e QA_RENDER_PORT=3117 -e QA_HOST_RULES="MAP *.localhost host.docker.internal" -e QA_LOOPBACK_HOST=host.docker.internal \
  -e QA_NO_SANDBOX=1 mcr.microsoft.com/playwright:v1.66.1-noble \
  node_modules/.bin/tsx scripts/qa-resource.ts --label docker-1536m-2cpu --reps 2
```
The renderer keeps running on the host (`next start -p 3117`); `QA_HOST_RULES` and `QA_LOOPBACK_HOST` (added to `src/qa/browser.ts` and `src/qa/link-probe.ts`) point the container's browser and prober at it. Inside a container the harness reads CPU from the cgroup and RSS from `ps`; also read `memory.peak` from `/sys/fs/cgroup/` for the number the OOM killer sees. `node_modules` must be a Linux install (`npm ci` in the container) because the host one is macOS.

## Publish smoke-check contract (design 5.3), as a tested module
`src/qa/smoke.ts` (`runSmoke`), tests in `src/qa/smoke.test.ts` (7 tests). Runs after a version is published and warmed, against the PUBLIC URL; `ok: false` means the publisher keeps the previous version live. Network pieces are injected (`SmokeDeps`) so the contract is unit-tested and the backend plugs in later.

| Check | Passes when | Status today |
|---|---|---|
| `pages_200` | every page returns 200, `text/html`, has a `<title>` and at least 500 bytes of body | live-tested through the harness against the renderer |
| `contact_links` | every `tel:`, `mailto:`, `wa.me`/`api.whatsapp.com` link on every page is well formed (`checkContactLink`) | live-tested the same way |
| `widget_config` | the widget config endpoint answers 200 JSON for the tenant; skipped when chat is disabled; FAILS if chat is on but tenant id or public key is missing | **unit-tested with a fake fetch only**: path, `X-API-Key` header and tenant-UUID argument are read from `app/api/v1/endpoints/widget.py:363` in the backend repo; not called against a live backend here |
| `form_submit` | each collection accepts a test entry (`submitTestEntry`, clearly marked test and removed afterwards) | **pluggable, skipped until the backend has collections**; reported as "NOT verified", never as a pass |
| `mobile_budget` | at 360 px: transfer, request count, CLS and LCP inside the budget (`DEFAULT_BUDGET`) | live-tested through the harness (the publish scenario above) |
