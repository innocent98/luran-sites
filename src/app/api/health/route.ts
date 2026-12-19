/**
 * Liveness only: the process is up and can answer. Deliberately no call to the Luran API (a database blip must not make
 * the orchestrator restart a healthy renderer; the stale-copy path in docs/public-api.md section 2 is what rides it out).
 * Not reachable from the public internet: the edge answers 404 for /api/* (docs/runbook/renderer-staging.md). Tenant hosts
 * never reach it either: the proxy only lets renderer hosts (127.0.0.1, the bare sites domain) through to /api/*.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
