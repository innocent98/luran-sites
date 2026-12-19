/**
 * Live verification of host routing, ISR and revalidation against a RUNNING renderer + mock API.
 *   npx tsx scripts/mock-api.ts &
 *   LURAN_LOCAL_VERIFY=1 SITES_DOMAIN=localhost LURAN_API_BASE=http://127.0.0.1:4010/api/v1 RENDERER_KEY=mock-renderer-key REVALIDATE_SECRET=s3cret-test next start -p 3120 &
 *   RENDERER=http://127.0.0.1:3120 npx tsx scripts/verify-routing.ts
 * Prints one line per check; exit code 1 on any failure.
 */
import http from "node:http";
import { createPrivateKey, randomUUID, sign } from "node:crypto";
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
      r.on("end", () => resolve({ res: { status: r.statusCode ?? 0, headers: { get: (n) => { const v = r.headers[n.toLowerCase()]; return (Array.isArray(v) ? v[0] : v) ?? null; } } }, text: Buffer.concat(chunks).toString() }));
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

const PRIV = process.env.PREVIEW_PRIVATE_KEY?.replace(/\\n/g, "\n");
function mint(over: Record<string, unknown> = {}) {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const h = enc({ alg: "EdDSA", typ: "luran-preview" });
  const c = enc({ iss: "luran-api", aud: "luran-renderer-preview", sub: "site_glow-salon", ver: "ver_glow-salon_1", iat: now - 5, exp: now + 600, jti: randomUUID(), ...over });
  return `${h}.${c}.${sign(null, Buffer.from(`${h}.${c}`), createPrivateKey(PRIV!)).toString("base64url")}`;
}

async function previewChecks() {
  if (!PRIV) return console.log("SKIP  preview checks (set PREVIEW_PRIVATE_KEY and start the renderer with the matching PREVIEW_PUBLIC_KEY)");
  const framed = (r: { headers: { get(n: string): string | null } }) => r.headers.get("content-security-policy") ?? "";
  const plain = await hit("glow-salon.localhost", "/?preview=1");
  check("tenant pages forbid framing (frame-ancestors 'none')", framed(plain.res).includes("frame-ancestors 'none'"), framed(plain.res));
  check("?preview=1 without a token shows the published page, never cached (private, no-store, noindex)", plain.res.status === 200 && plain.res.headers.get("cache-control") === "private, no-store" && /noindex/.test(plain.res.headers.get("x-robots-tag") ?? "") && plain.res.headers.get("referrer-policy") === "no-referrer", plain.res.headers.get("cache-control") ?? "");
  const plainPage = await hit("glow-salon.localhost", "/");
  check("the same page without ?preview=1 keeps its public ISR caching", plainPage.res.status === 200 && /s-maxage/.test(plainPage.res.headers.get("cache-control") ?? ""), plainPage.res.headers.get("cache-control") ?? "");
  const forged = await hit("glow-salon.localhost", "/", { headers: { "x-luran-preview-ver": "ver_x" } });
  check("a forged x-luran-preview-ver header changes nothing", forged.res.status === 200 && /s-maxage/.test(forged.res.headers.get("cache-control") ?? ""));
  for (const [name, tok] of [["expired", mint({ exp: Math.floor(Date.now() / 1000) - 5 })], ["other site", mint({ sub: "site_mama-nkechi-kitchen" })], ["garbage", "a.b.c"]] as const) {
    // Since the token-hygiene change a token is always answered by a 303 to the same URL without it; a bad one sets no cookie.
    const r = await hit("glow-salon.localhost", `/?preview=1&pt=${tok}`);
    const after = await hit("glow-salon.localhost", "/?preview=1");
    check(`${name} token is ignored (303 to a clean URL, no cookie, then the normal page)`, r.res.status === 303 && !(r.res.headers.get("location") ?? "").includes("pt=") && !r.res.headers.get("set-cookie") && after.res.status === 200 && framed(after.res).includes("'none'"));
  }
  const ok = await hit("glow-salon.localhost", `/about?preview=1&pt=${mint()}`);
  const cookie = ok.res.headers.get("set-cookie") ?? "";
  check("valid token: 303 to the same URL without pt, httpOnly Secure SameSite=None Partitioned cookie", ok.res.status === 303 && !(ok.res.headers.get("location") ?? "").includes("pt=") && /HttpOnly/i.test(cookie) && /Secure/i.test(cookie) && /SameSite=none/i.test(cookie) && /Partitioned/i.test(cookie), ok.res.headers.get("location") ?? "");
  const pv = await hit("glow-salon.localhost", "/?preview=1", { headers: { cookie: cookie.split(";")[0] } });
  check("preview with the cookie: 200, private no-store, noindex, framable only by the dashboard origins", pv.res.status === 200 && /no-store/.test(pv.res.headers.get("cache-control") ?? "") && /noindex/.test(pv.res.headers.get("x-robots-tag") ?? "") && !framed(pv.res).includes("'none'") && pv.text.includes("Glow Beauty Studio"), framed(pv.res));
  check("preview response: Referrer-Policy no-referrer, never in a shared cache (no public / s-maxage)", pv.res.headers.get("referrer-policy") === "no-referrer" && !/public|s-maxage/.test(pv.res.headers.get("cache-control") ?? ""), `${pv.res.headers.get("referrer-policy")} / ${pv.res.headers.get("cache-control")}`);
  // Sec-Fetch-Dest (docs/sop/renderer-preview-hardening.md): where the browser says where the request goes, it must say iframe.
  const IFRAME = { "sec-fetch-dest": "iframe" };
  const viaIframe = await hit("glow-salon.localhost", `/about?preview=1&pt=${mint()}`, { headers: IFRAME });
  check("token redeemed from an iframe: 303 and a cookie", viaIframe.res.status === 303 && !!viaIframe.res.headers.get("set-cookie"));
  const inTab = await hit("glow-salon.localhost", `/about?preview=1&pt=${mint()}`, { headers: { "sec-fetch-dest": "document" } });
  check("the same kind of token opened in a TAB (document): 303, no cookie", inTab.res.status === 303 && !inTab.res.headers.get("set-cookie") && !(inTab.res.headers.get("location") ?? "").includes("pt="));
  const cookieInTab = await hit("glow-salon.localhost", "/?preview=1", { headers: { cookie: cookie.split(";")[0], "sec-fetch-dest": "document" } });
  check("a valid cookie in a TAB shows no draft (the normal page, framing forbidden)", cookieInTab.res.status === 200 && framed(cookieInTab.res).includes("frame-ancestors 'none'"));
  const cookieInFrame = await hit("glow-salon.localhost", "/?preview=1", { headers: { cookie: cookie.split(";")[0], ...IFRAME } });
  check("the same cookie in an iframe still shows the draft (reload keeps working)", cookieInFrame.res.status === 200 && !framed(cookieInFrame.res).includes("'none'") && /no-store/.test(cookieInFrame.res.headers.get("cache-control") ?? ""));
  if (process.env.PREVIEW_SINGLE_USE === "1") {
    const once = mint();
    const first = await hit("glow-salon.localhost", `/?preview=1&pt=${once}`, { headers: IFRAME });
    const replay = await hit("glow-salon.localhost", `/?preview=1&pt=${once}`, { headers: IFRAME });
    check("PREVIEW_SINGLE_USE=1: first exchange sets the cookie, a replay of the same token does not", !!first.res.headers.get("set-cookie") && replay.res.status === 303 && !replay.res.headers.get("set-cookie"));
    const again = await hit("glow-salon.localhost", "/?preview=1", { headers: { cookie: (first.res.headers.get("set-cookie") ?? "").split(";")[0], ...IFRAME } });
    check("PREVIEW_SINGLE_USE=1: reloading on the cookie keeps showing the draft", again.res.status === 200 && again.text.includes("Glow Beauty Studio"));
  } else console.log("SKIP  single-use checks (start the renderer with PREVIEW_SINGLE_USE=1 and run again)");
  const un = await hit("unpublished-demo.localhost", "/?preview=1");
  check("an unpublished site without a token: 404", un.res.status === 404);
  const tokUn = mint({ sub: "site_unpublished-demo", ver: "ver_unpublished-demo_1" });
  const r1 = await hit("unpublished-demo.localhost", `/?preview=1&pt=${tokUn}`);
  const pv2 = await hit("unpublished-demo.localhost", "/?preview=1", { headers: { cookie: (r1.res.headers.get("set-cookie") ?? "").split(";")[0] } });
  check("an unpublished draft previews with a valid token", r1.res.status === 303 && pv2.res.status === 200 && pv2.text.includes("Demo unpublished-demo"), `status ${pv2.res.status}`);
  const susp = await hit("suspended-abuse-demo.localhost", `/?preview=1&pt=${mint({ sub: "site_suspended-abuse-demo" })}`);
  const suspAfter = await hit("suspended-abuse-demo.localhost", "/?preview=1", { headers: { cookie: (susp.res.headers.get("set-cookie") ?? "").split(";")[0] } });
  check("a suspended site never previews, even with a valid token (no cookie, then 410)", susp.res.status === 303 && !susp.res.headers.get("set-cookie") && suspAfter.res.status === 410);
}

async function main() {
  await previewChecks();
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
