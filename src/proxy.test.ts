import { test, before } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { NextRequest } from "next/server";

const kp = generateKeyPairSync("ed25519");
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
function mint(over: Record<string, unknown> = {}) {
  const h = enc({ alg: "EdDSA", typ: "luran-preview", kid: "k1" });
  const c = enc({ iss: "luran-api", aud: "luran-renderer-preview", sub: "danfo-strength", ver: "ver_1", iat: now() - 5, exp: now() + 600, jti: "j1", ...over });
  return `${h}.${c}.${sign(null, Buffer.from(`${h}.${c}`), kp.privateKey).toString("base64url")}`;
}

/** Flip the first character of the signature, so the result always differs. */
const tamper = (t: string) => {
  const [h, c, sig] = t.split(".");
  return `${h}.${c}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;
};

let proxy: (req: NextRequest) => Promise<Response>;
before(async () => {
  Object.assign(process.env, { SITES_SOURCE: "disk", SITES_DOMAIN: "sites.test", NODE_ENV: "production", PREVIEW_FRAME_ANCESTORS: "https://app.example.test" });
  process.env.PREVIEW_PUBLIC_KEYS = JSON.stringify({ k1: kp.publicKey.export({ type: "spki", format: "pem" }).toString() });
  ({ proxy } = await import("./proxy"));
});

const call = (path: string, host = "danfo-strength.sites.test", cookie?: string) =>
  proxy(new NextRequest(`https://${host}${path}`, { headers: { host, ...(cookie ? { cookie } : {}) } }));

const hardened = (r: Response) => {
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.match(r.headers.get("cache-control") ?? "", /no-store/);
};
const noToken = (r: Response, token: string) => {
  const seen = [r.headers.get("location"), r.headers.get("x-middleware-rewrite"), r.headers.get("x-middleware-request-url")].join(" ");
  assert.ok(!seen.includes(token) && !/[?&]pt=/.test(seen), `token leaked: ${seen}`);
};

test("a valid token becomes a host-only cookie and the URL is cleaned", async () => {
  const t = mint();
  const r = await call(`/about?preview=1&pt=${t}&x=1`);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "https://danfo-strength.sites.test/about?preview=1&x=1");
  hardened(r);
  const cookie = r.headers.get("set-cookie") ?? "";
  assert.match(cookie, /luran_pv=/);
  for (const a of ["HttpOnly", "Secure", "SameSite=none", "Partitioned", "Path=/"]) assert.ok(cookie.toLowerCase().includes(a.toLowerCase()), a);
  assert.ok(!/domain=/i.test(cookie), "host-only: no Domain attribute");
  const max = Number(/max-age=(\d+)/i.exec(cookie)?.[1]);
  assert.ok(max > 0 && max <= 30 * 60, `cookie lifetime ${max}s must not outlive the token`);
  assert.match(r.headers.get("content-security-policy") ?? "", /frame-ancestors https:\/\/app\.example\.test/);
});

test("every failing token still gets cleaned, hardened, and no cookie", async () => {
  const bad: [string, string][] = [
    ["expired", mint({ exp: now() - 10 })],
    ["wrong site", mint({ sub: "other-site" })],
    ["junk", "not.a.jwt"],
    ["tampered", tamper(mint())],
  ];
  for (const [label, t] of bad) {
    const r = await call(`/?preview=1&pt=${t}`);
    assert.equal(r.status, 303, label);
    assert.equal(r.headers.get("location"), "https://danfo-strength.sites.test/?preview=1", label);
    assert.ok(!r.headers.get("set-cookie"), `${label}: no cookie`);
    hardened(r);
    noToken(r, t);
  }
});

test("a token without preview=1, an empty token and repeated tokens are all stripped", async () => {
  const t = mint();
  for (const q of [`?pt=${t}`, `?pt=`, `?pt=a&pt=b&y=2`]) {
    const r = await call(`/${q}`);
    assert.equal(r.status, 303, q);
    assert.ok(!/pt=/.test(r.headers.get("location") ?? ""), q);
    assert.ok(!r.headers.get("set-cookie"), q);
    hardened(r);
  }
});

test("a token on a missing, internal or renderer host never makes a cacheable or leaky response", async () => {
  const t = mint();
  const nf = await call(`/?preview=1&pt=${t}`, "nobody-here.sites.test");
  hardened(nf);
  noToken(nf, t);
  const internal = await call(`/t/danfo-strength.sites.test?pt=${t}`);
  assert.equal(internal.status, 404);
  hardened(internal);
  const renderer = await call(`/?pt=${t}`, "sites.test");
  hardened(renderer);
});

test("without a token nothing changes: published pages keep their normal headers", async () => {
  const r = await call("/");
  assert.equal(r.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.ok(!/no-store/.test(r.headers.get("cache-control") ?? ""));
  assert.match(r.headers.get("x-middleware-rewrite") ?? "", /\/t\/danfo-strength\.sites\.test/);
});

const post = (path: string, host = "danfo-strength.sites.test") => proxy(new NextRequest(`https://${host}${path}`, { method: "POST", headers: { host } }));

test("form submissions: POST /_luran/forms/<key> is rewritten to the internal handler, nothing else is", async () => {
  const ok = await post("/_luran/forms/enquiry");
  assert.match(ok.headers.get("x-middleware-rewrite") ?? "", /\/f\/danfo-strength\.sites\.test\/enquiry$/);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const get = await call("/_luran/forms/enquiry");
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  assert.doesNotMatch((await post("/_luran/forms/Bad_Key")).headers.get("x-middleware-rewrite") ?? "", /\/f\//, "a malformed key is not routed to the handler");
  assert.equal((await post("/_luran/forms/enquiry", "nobody-here.sites.test")).status, 404, "unknown host");
  assert.equal((await call("/f/danfo-strength.sites.test/enquiry")).status, 404, "the internal prefix is not reachable from outside");
});

const get = (path: string, host = "danfo-strength.sites.test") => proxy(new NextRequest(`https://${host}${path}`, { headers: { host } }));

test("form start: GET /_luran/forms/<key>/start is rewritten to the signing handler, no-store; other methods and hosts are not", async () => {
  const ok = await get("/_luran/forms/enquiry/start");
  assert.match(ok.headers.get("x-middleware-rewrite") ?? "", /\/f\/danfo-strength\.sites\.test\/enquiry\/start$/);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const wrong = await post("/_luran/forms/enquiry/start");
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "GET");
  assert.equal((await get("/_luran/forms/enquiry/start", "nobody-here.sites.test")).status, 404, "unknown host");
  assert.doesNotMatch((await get("/_luran/forms/Bad_Key/start")).headers.get("x-middleware-rewrite") ?? "", /\/f\//, "a malformed key is not routed");
  assert.doesNotMatch((await get("/_luran/forms/enquiry/start/extra")).headers.get("x-middleware-rewrite") ?? "", /\/f\//, "nothing deeper");
  assert.equal((await get("/f/danfo-strength.sites.test/enquiry/start")).status, 404, "the internal prefix is still closed");
});
