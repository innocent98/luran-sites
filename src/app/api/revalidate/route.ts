/**
 * POST /api/revalidate  (docs/public-api.md section 3)
 * Auth: Authorization: Bearer <REVALIDATE_SECRET>, constant-time compare. Only reachable on renderer hosts
 * (the proxy rewrites tenant-host requests away from /api/*).
 *   site:<id> / bound:<id>  -> resolve hosts through the API, purge host:<h>
 *   host:<h>                -> purge directly
 */
import { revalidateTag } from "next/cache";
import { timingSafeEqual } from "node:crypto";
import { clearGate, fetchSiteHosts } from "@/api/client";
import { revalidateSecret } from "@/api/config";
import { RevalidateBody } from "@/api/schema";

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const err = (status: number, code: string, message: string) => json(status, { error: { code, message } });

function authorised(header: string | null): boolean {
  const secret = revalidateSecret();
  if (!secret || !header?.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  if (!authorised(req.headers.get("authorization"))) return err(401, "unauthorized", "Missing or invalid credentials.");
  const body = RevalidateBody.safeParse(await req.json().catch(() => null));
  if (!body.success) return err(400, "invalid_body", "Expected { tags: string[] } with 1 to 50 tags of the form site:<id>, bound:<id> or host:<host>.");

  const hosts = new Set<string>();
  for (const tag of body.data.tags) {
    if (tag.startsWith("host:")) hosts.add(tag.slice(5));
    else {
      try {
        for (const h of await fetchSiteHosts(tag.slice(tag.indexOf(":") + 1))) hosts.add(h);
      } catch {
        // The API's own retry (5 min) and the 60 s TTL cover a failed lookup; report so the caller retries.
        return err(502, "hosts_lookup_failed", "Could not resolve the site's hosts; retry.");
      }
    }
  }
  for (const h of hosts) {
    revalidateTag(`host:${h}`, { expire: 0 }); // blocking: a suspension must not keep serving stale HTML
    clearGate(h);
  }
  return json(200, { revalidated: body.data.tags, at: new Date().toISOString() });
}
