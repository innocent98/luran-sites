# QA worker: what Chromium costs, and where to run it (Q4)

Measured twice: on the host (macOS arm64, 8 cores, 16 GB, no limit) and **inside `docker run --memory=1536m --memory-swap=1536m --cpus=2` on the official `mcr.microsoft.com/playwright:v1.66.1-noble` image** (Adebayo approved the pull; Docker Desktop VM has 2 CPUs / 3 GB shared with his other containers; one measurement at a time; the measuring container was removed afterwards and the image left in place). The container used the image's own Chromium 1260 on Linux, the renderer stayed on the host (`next start -p 3117`), and the browser/prober were pointed at it with `QA_HOST_RULES` / `QA_LOOPBACK_HOST` (`src/qa/browser.ts`, `src/qa/link-probe.ts`).

## Numbers
Workload: `gen-adebayo-fashion` (3 pages), one shared Chromium per worker process, third-party photos replayed from a local cache (so wall time is a lower bound: real photo hosts add network time). Harness: `scripts/qa-resource.ts` (2 repetitions each; cold = browser launch included, warm = 3 runs back to back on one browser). Raw: `docs/qa/resource/host-macos.json`, `docs/qa/resource/docker-1536m-2cpu.json`. The host was shared (load average 3 to 7), the Docker VM was shared with other containers; wall times are noisy, CPU-seconds and the cgroup peak are the steadier figures. "cgroup peak" is `memory.current` sampled every 120 ms inside the container: **the number the OOM killer sees** (it includes some reclaimable page cache). The summed-RSS column overcounts shared Chromium pages and is shown only for comparison.

| Workload | Conc. | Where | Wall per run | CPU-s per run | Peak memory |
|---|---|---|---|---|---|
| **Generate QA** (3 viewports x 3 pages, screenshots, pixel contrast, axe, link probe) | 1 | host | 17.6 s cold / 17.3 s warm | 13.3 / 12.9 | 0.95 / 1.10 GB (summed RSS) |
| same | 1 | **Docker 1.5 GB / 2 CPU** | **21.4 s cold / 19.8 s warm** | **17.9 / 16.6** | **cgroup 1.08 / 1.11 GB** |
| same | 2 | host | 18.0 / 17.6 s | 14.2 / 13.3 | 1.95 / 2.12 GB (summed RSS) |
| same | 2 | **Docker 1.5 GB / 2 CPU** | **24.9 s cold / 22.6 s warm** | 17.7 / 16.4 | **cgroup 1.536 GB = the limit** (no OOM kill, no failed run, but zero headroom and slower) |
| **Publish check** (smoke + 360px mobile budget) | 1 | host | 4.4 / 4.1 s | 2.5 / 1.9 | 0.65 / 0.68 GB (summed RSS) |
| same | 1 | **Docker** | **5.2 / 4.7 s** | 4.1 / 3.1 | **cgroup 0.76 GB** |
| same | 2 | Docker | 6.2 / 5.8 s | 3.9 / 3.1 | cgroup 1.13 / 1.16 GB |

Reading it:
- **One generate-QA fits in 1.5 GB** (peak 1.11 GB, about 0.4 GB spare) and takes about 20 s and 17 CPU-seconds with 2 CPUs. **Two at once do not fit**: the cgroup sat at the limit and each run slowed by about 15%. My earlier guess that a Linux cgroup would charge much less than macOS RSS was **wrong**: the real per-job memory is about 1.1 GB.
- CPU, not memory, is not the constraint at concurrency 1 (about 0.85 of one core on average); memory is.
- Linux/Docker used about 30% more CPU-seconds than the Mac for the same job (17 against 13), so size CPU from the Docker figure.
- Peak grew about 40 MB between a cold run and three warm runs: no leak visible over 3 runs; not tested over hundreds (the worker recycles the browser every 50 jobs).
- Cost per run: about 17 CPU-seconds per generate-QA, so 1,000 sites a day is about 4.7 CPU-hours a day. The vision critique adds LLM cost, not compute (`critique-report.md`).

## Recommendation
| Question | Recommendation | Why |
|---|---|---|
| VPS slice or separate VM? | **A separate small VM (2 vCPU, 4 GB) for the QA worker**, or a cgroup-limited container on the existing VPS only if that VPS has at least 3 GB genuinely free. | A job peaks at 1.1 GB and Chromium spikes in bursts; sharing a memory-tight VPS with the API risks the OOM killer picking the API. A separate VM also gives the clean network boundary the egress rule below needs. |
| Queue concurrency | **1 per worker process**; scale by adding workers. | Measured: 2 concurrent jobs reach 1.54 GB (the whole 1.5 GB limit) and run slower. |
| Memory limit | **2 GB per worker at concurrency 1** (`--memory=2g --memory-swap=2g`). 1.5 GB works for a 3-page site but leaves 0.4 GB; a 6-page or photo-heavy site would use more. 3.5 GB if you ever run concurrency 2. | Headroom for heavy sites; swap off so a runaway job dies fast. |
| CPU | **2 vCPUs** per worker. | 17 CPU-s over about 20 s. |
| Timeouts | Per job **60 s for generate-QA** (measured 20 s for a 3-page site; a 6-page site is about 40 s) and **20 s for the publish check** (measured 5 s); per-page navigation 30 s (already in the runner). The server default is 120 s (`QA_JOB_TIMEOUT_MS`); tighten it. | A job that takes 3x its measured time is stuck, not slow. |
| Browser lifetime | Recycle Chromium every 50 jobs (`QA_RECYCLE_AFTER_JOBS`, implemented); one browser, a fresh context per page. | Bounds slow growth. |
| Queue depth | 429 above 10 waiting jobs (`QA_MAX_QUEUE`, implemented); the caller retries with backoff. | At 20 s a job, 10 waiting is about 3 minutes. |

## Deployment: network rules the worker needs (security)
The worker renders pages that **tenants control** (their own images and links), so it is an SSRF target. The code blocks private and loopback ranges in the browser and the link prober (`src/qa/net-policy.ts`), but a browser's own DNS lookup can still be raced (rebinding) between the check and the fetch. **Production must also deny the worker VM or container egress to private ranges at the network level**: RFC1918 (10/8, 172.16/12, 192.168/16), 169.254.0.0/16 (cloud metadata), 127/8 and `::1`, fc00::/7, fe80::/10, and the host's own addresses, allowing only the renderer's address and the public internet. Put the bearer `QA_TOKEN` in the environment of the backend only.

## Reproduce the Docker measurement
```bash
# 1. a Linux copy of the harness (node_modules is platform specific); the renderer keeps running on the host: npx next start -p 3117
rsync -a --exclude node_modules --exclude .next --exclude qa-out --exclude scratch --exclude .git ./ /tmp/qa-linux/
docker run --rm -v /tmp/qa-linux:/app -w /app mcr.microsoft.com/playwright:v1.66.1-noble npm ci
# 2. the measured run (sites/ is mounted so temp specs reach the host renderer)
docker run --name qa-measure --memory=1536m --memory-swap=1536m --cpus=2 \
  -v /tmp/qa-linux:/app -v "$PWD/sites":/app/sites -w /app \
  -e QA_RENDER_PORT=3117 -e "QA_HOST_RULES=MAP *.localhost host.docker.internal" -e QA_LOOPBACK_HOST=host.docker.internal \
  -e QA_NO_SANDBOX=1 -e QA_IMAGE_CACHE=/app/.qa-cache/images \
  mcr.microsoft.com/playwright:v1.66.1-noble node_modules/.bin/tsx scripts/qa-resource.ts --label docker-1536m-2cpu --reps 2
docker rm -f qa-measure
```
`--no-sandbox` is used only for the measurement; in production run Chromium with the sandbox (a seccomp profile or `--cap-add SYS_ADMIN`) rather than disabling it.

## Publish smoke-check contract (design 5.3), as a tested module
`src/qa/smoke.ts` (`runSmoke`), tests in `src/qa/smoke.test.ts` (7 tests). Runs after a version is published and warmed, against the PUBLIC URL; `ok: false` means the publisher keeps the previous version live. Network pieces are injected (`SmokeDeps`) so the contract is unit-tested and the backend plugs in later.

| Check | Passes when | Status today |
|---|---|---|
| `pages_200` | every page returns 200, `text/html`, has a `<title>` and at least 500 bytes of body | live-tested through the harness against the renderer |
| `contact_links` | every `tel:`, `mailto:`, `wa.me`/`api.whatsapp.com` link on every page is well formed (`checkContactLink`) | live-tested the same way |
| `widget_config` | the widget config endpoint answers 200 JSON for the tenant; skipped when chat is disabled; FAILS if chat is on but tenant id or public key is missing | **unit-tested with a fake fetch only**: path, `X-API-Key` header and tenant-UUID argument are read from `app/api/v1/endpoints/widget.py:363` in the backend repo; not called against a live backend here |
| `form_submit` | each collection accepts a test entry (`submitTestEntry`, clearly marked test and removed afterwards) | **pluggable, skipped until the backend has collections**; reported as "NOT verified", never as a pass |
| `mobile_budget` | at 360 px: transfer, request count, CLS and LCP inside the budget (`DEFAULT_BUDGET`) | live-tested through the harness (the publish scenario above) |
