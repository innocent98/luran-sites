/**
 * Live verification of host routing, ISR and revalidation against a RUNNING renderer + mock API.
 *   npx tsx scripts/mock-api.ts &
 *   LURAN_API_BASE=http://127.0.0.1:4010/api/v1 RENDERER_KEY=mock-renderer-key REVALIDATE_SECRET=s3cret-test next start -p 3120 &
 *   RENDERER=http://127.0.0.1:3120 npx tsx scripts/verify-routing.ts
 * Prints one line per check; exit code 1 on any failure.
 */
import http from "node:http";
const R = process.env.RENDERER ?? "http://127.0.0.1:3120";
const MOCK = process.env.MOCK ?? "http://127.0.0.1:4010";
const SECRET = process.env.REVALIDATE_SECRET ?? "s3cret-test";
let failed = 0;

// undici's fetch ignores a custom Host header, so go through node:http.
function hit(host: string, path = "/", init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const u = new URL(R);
  return new Promise<{ res: { status: number; headers: { get(n: string): string | null } }; text: string }>((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path, method: init.method ?? "GET", headers: { host, ...(init.headers ?? {}) } }, (r) => {
      const chunks: Buffer[] = [];
      r.on("data", (c) => chunks.push(c));
      r.on("end", () => resolve({ res: { status: r.statusCode ?? 0, headers: { get: (n) => (r.headers[n.toLowerCase()] as string | undefined) ?? null } }, text: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    if (init.body) req.write(init.body);
    req.end();
  });
}
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}
const revalidate = (tags: string[], auth = `Bearer ${SECRET}`) =>
  fetch(`${R}/api/revalidate`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify({ tags }) });
const setState = (slug: string, state: string) => fetch(`${MOCK}/__mock/state`, { method: "POST", body: JSON.stringify({ slug, state }) });

async function main() {
  const a = await hit("glow-salon.localhost");
  check("published site renders (200, ISR miss or hit)", a.res.status === 200 && a.text.includes("Glow Beauty Studio"), `x-nextjs-cache=${a.res.headers.get("x-nextjs-cache")}`);
  const b = await hit("glow-salon.localhost");
  check("second request is an ISR HIT with s-maxage=60", b.res.headers.get("x-nextjs-cache") === "HIT" && /s-maxage=60/.test(b.res.headers.get("cache-control") ?? ""), b.res.headers.get("cache-control") ?? "");
  check("unknown page on a real site is a real 404", (await hit("glow-salon.localhost", "/nope")).res.status === 404);
  check("unknown host: 404 status page, noindex, no-store", await (async () => { const r = (await hit("nobody.localhost")).res; return r.status === 404 && r.headers.get("x-robots-tag")?.includes("noindex") === true && r.headers.get("cache-control") === "no-store"; })());
  check("unpublished: 404", (await hit("unpublished-demo.localhost")).res.status === 404);
  const ab = await hit("suspended-abuse-demo.localhost");
  check("suspended (abuse): 410, shows no tenant content", ab.res.status === 410 && !ab.text.includes("Demo suspended"));
  const pa = await hit("suspended-paused-demo.localhost");
  check("suspended (paused): 503 + Retry-After 3600", pa.res.status === 503 && pa.res.headers.get("retry-after") === "3600");
  const dn = await hit("down-demo.localhost");
  check("API down and no cached copy: 503 + Retry-After 60", dn.res.status === 503 && dn.res.headers.get("retry-after") === "60");
  const mv = await hit("moved-demo.localhost", "/about?x=1");
  check("non-primary host: 308 to primary, path and query kept", mv.res.status === 308 && mv.res.headers.get("location") === "http://www.moved-demo.example/about?x=1", mv.res.headers.get("location") ?? "");
  check("renderer host serves the landing page", (await hit("localhost")).res.status === 200);
  check("internal prefixes /t and /p are not reachable", (await hit("glow-salon.localhost", "/t/glow-salon.localhost")).res.status === 404 && (await hit("localhost", "/p/x")).res.status === 404);
  check("malformed Host header: 400", (await hit("bad host")).res.status === 400);
  check("tenant host cannot reach /api/revalidate", (await hit("glow-salon.localhost", "/api/revalidate", { method: "POST", headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" }, body: JSON.stringify({ tags: ["host:glow-salon.localhost"] }) })).res.status === 404);

  check("revalidate without credentials: 401", (await revalidate(["host:glow-salon.localhost"], "")).status === 401);
  check("revalidate with a wrong secret: 401", (await revalidate(["host:glow-salon.localhost"], "Bearer wrong")).status === 401);
  check("revalidate with a bad body: 400 invalid_body", await (async () => { const r = await revalidate(["nope"]); return r.status === 400 && (await r.json()).error.code === "invalid_body"; })());

  // Suspension: before the purge the cached page still serves; after it the very next request is 410.
  await setState("glow-salon", "suspended_abuse");
  check("before purge the cached page still serves", (await hit("glow-salon.localhost")).res.status === 200);
  const rv = await revalidate(["site:site_glow-salon", "bound:site_glow-salon"]);
  const rvBody = await rv.json();
  check("revalidate site:+bound: 200 with the documented body", rv.status === 200 && JSON.stringify(rvBody.revalidated) === JSON.stringify(["site:site_glow-salon", "bound:site_glow-salon"]) && typeof rvBody.at === "string");
  check("next request after purge: 410", (await hit("glow-salon.localhost")).res.status === 410);
  await setState("glow-salon", "published");
  await revalidate(["host:glow-salon.localhost"]);
  const back = await hit("glow-salon.localhost");
  check("republish + purge: 200 again", back.res.status === 200 && back.text.includes("Glow Beauty Studio"));

  // Stale copy beats down: warm a host, take the API down, purge nothing, wait for the gate TTL (15s).
  await hit("mama-nkechi-kitchen.localhost");
  await setState("mama-nkechi-kitchen", "down");
  await new Promise((r) => setTimeout(r, 16_000));
  const stale = await hit("mama-nkechi-kitchen.localhost");
  check("API outage after warm-up: last good copy keeps serving", stale.res.status === 200 && stale.text.includes("Mama Nkechi"));
  await setState("mama-nkechi-kitchen", "published");

  console.log(failed ? `\n${failed} FAILED` : "\nall checks passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(2);
});
