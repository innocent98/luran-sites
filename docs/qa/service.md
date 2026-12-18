# QA worker as a service

What shipped: the QA worker (`src/qa/server.ts`) packaged as a container image, `deploy/qa/Dockerfile`, with a documented HTTP contract. Every response body below was captured from the **container running with the hardening flags in "Run it"** (`docs/qa/captures/service-*.body|status`), except where a row says otherwise.

## Contract
| | |
|---|---|
| `GET /healthz` | no auth. `200 {"ok":true,"queued":0}`. `queued` = jobs waiting (the running job is not counted). Used by the image's `HEALTHCHECK`. |
| `POST /qa` | auth required. Body: exactly one of `renderUrl` (string URL) or `spec` (disabled in the image), optional `viewports` (array of widths from 360, 768, 1280), `checkExternalLinks` (bool), `maxPages` (1 to 12). Returns the full `QaReport` (fields below). Blocks until the job is done (typically 5 to 20 s). |
| `GET /qa/<id>/<file>.png` | auth required. Screenshots named in the report, `image/png`. Kept in `QA_OUT_DIR` (a tmpfs in the recommended run, so lost on restart). |
| Auth | shared secret in `Authorization: Bearer <QA_TOKEN>` (constant-time compare). The process **refuses to start** on a non-loopback address without `QA_TOKEN`. `/healthz` is the only unauthenticated route. |

Report fields the backend needs: `blocked` (true if any error-level finding: do not publish), `summary` `{errors, warnings, info}`, `findings[]` (each: `code`, `severity`, `message`, `viewports`, `page`, `sectionId`, `detail`), `notVerified[]` (what the check could not prove: show it, never imply a clean pass beyond it), `viewports[].pages[]` (`screenshot` path, `metrics`, `sections`), `durationMs`. Full shape and finding codes: `docs/fe-integration-guide-qa-api.md`.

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
| 429 | `{"error":"queue full, retry later","queued":0}` (captured with `QA_MAX_QUEUE=0`, so `queued` was 0; in normal operation it equals the limit) | more than `QA_MAX_QUEUE` jobs waiting | retry with backoff (2 s, 4 s, 8 s) |
| 504 | `{"error":"qa job timed out"}` (captured with `QA_JOB_TIMEOUT_MS=300`) | job exceeded `QA_JOB_TIMEOUT_MS`; the shared browser is restarted | retry once; if it repeats, mark the site "QA unavailable", never "passed" |
| 500 | `{"error":"<first 200 chars>"}` | unexpected failure. **Not captured live.** | treat like 504 |

## Environment
| Variable | Image default | Meaning |
|---|---|---|
| `QA_TOKEN` | none, **required** | shared secret for `Authorization: Bearer` |
| `QA_HOST` / `QA_PORT` | `0.0.0.0` / `3120` | listen address (loopback outside containers) |
| `QA_ALLOWED_HOSTS` | `.localhost` | comma list of host suffixes a `renderUrl` may use. **Set to the real tenant domain** (for example `.luran.site`), or the worker rejects everything |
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
Two layers, and only the first is verified:
1. **In the worker (tested, `src/qa/net-policy.ts`, 40+ unit cases):** every request the browser or link prober makes is allowed only to the origin under test or to a host that resolves **only to public addresses**. Private, loopback, link-local (cloud metadata), CGNAT, multicast and IPv6 non-global ranges are refused, including IPv4-mapped and 6to4 forms. The prober pins the checked address at connect time.
2. **At the network (recommended, NOT tested here):** a DNS-rebinding race against the browser remains possible, so also deny the container egress to private ranges on the host. Sketch for a Linux Docker host (put the QA container on its own bridge network, `docker network create --subnet 172.30.0.0/24 qa-net`, run with `--network qa-net`):
   ```bash
   for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 127.0.0.0/8; do
     iptables -I DOCKER-USER -s 172.30.0.0/24 -d "$net" -j DROP
   done
   iptables -I DOCKER-USER -s 172.30.0.0/24 -d <renderer private address, if any> -j ACCEPT   # inserted last = evaluated first
   ```
   (Also block the IPv6 equivalents with `ip6tables`.) Allowing only the renderer's own address is the strict form; the worker still needs public egress for tenant image CDNs and, if `checkExternalLinks` is on, for the tenants' external links, so a full allow-list by hostname is not possible without a proxy.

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
            if r.status_code not in (429, 504):
                r.raise_for_status()
        raise QaUnavailable(render_url)                      # leave the site unpublished-by-QA; never treat as "passed"
```
Rules for the job: send the **public render URL** of the site (not a spec); store `report` with the version being published; **`blocked: true` stops publishing** (show the findings to the owner or feed them to the edit loop, `docs/qa/critique-report.md`); `QaUnavailable` is a separate state from "failed" and from "passed". Run one job per worker at a time; scale with more containers. Memory guidance and sizing: `docs/qa/resource-report.md`.

## What was not tested
- A Linux production host (kernel, seccomp, userns, the iptables sketch).
- A real tenant domain: all runs targeted the local renderer through a host-resolver rule. TLS to a real `https://*.luran.site` origin was not exercised.
- Many consecutive jobs in the container (two were run; browser recycling is unit-tested only).
- The 500 response.
