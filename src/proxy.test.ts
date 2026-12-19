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

const call = (path: string, host = "danfo-strength.sites.test", cookie?: string, extra: Record<string, string> = {}) =>
  proxy(new NextRequest(`https://${host}${path}`, { headers: { host, ...(cookie ? { cookie } : {}), ...extra } }));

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

// --- preview hardening: serving the draft, Sec-Fetch-Dest, optional single use -------------------------------

const cookieOf = (r: Response) => /luran_pv=([^;]+)/.exec(r.headers.get("set-cookie") ?? "")?.[1];
const isPreviewRewrite = (r: Response) => /\/p\/danfo-strength\.sites\.test/.test(r.headers.get("x-middleware-rewrite") ?? "");

test("a draft is served only for a valid cookie, with every preview header on the response", async () => {
  const t = mint({ ver: "ver_7" });
  const r = await call("/about?preview=1", undefined, `luran_pv=${t}`, { "sec-fetch-dest": "iframe", "x-luran-preview-ver": "forged" });
  assert.ok(isPreviewRewrite(r), "rewritten to the dynamic /p route");
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(r.headers.get("content-security-policy"), "frame-ancestors https://app.example.test");
  assert.equal(r.headers.get("x-middleware-request-x-luran-preview-ver"), "ver_7", "the version comes from the signed cookie, never from the client");
  for (const bad of [undefined, "luran_pv=junk", `luran_pv=${tamper(t)}`, `luran_pv=${mint({ sub: "other-site" })}`, `luran_pv=${mint({ exp: now() - 5 })}`]) {
    const n = await call("/about?preview=1", undefined, bad, { "sec-fetch-dest": "iframe" });
    assert.ok(!isPreviewRewrite(n), `${bad}: no draft`);
  }
});

test("frame-ancestors is the configured dashboard origin, and closed ('none') when it is unset", async () => {
  const t = mint();
  const saved = process.env.PREVIEW_FRAME_ANCESTORS;
  try {
    delete process.env.PREVIEW_FRAME_ANCESTORS;
    const r = await call("/?preview=1", undefined, `luran_pv=${t}`);
    assert.equal(r.headers.get("content-security-policy"), "frame-ancestors 'none'");
    const ex = await call(`/?preview=1&pt=${t}`);
    assert.equal(ex.headers.get("content-security-policy"), "frame-ancestors 'none'");
  } finally {
    process.env.PREVIEW_FRAME_ANCESTORS = saved;
  }
});

test("Sec-Fetch-Dest: only an iframe may redeem a token or see a draft; a missing header is let through", async () => {
  const t = mint();
  const ok = await call(`/?preview=1&pt=${t}`, undefined, undefined, { "sec-fetch-dest": "iframe" });
  assert.ok(cookieOf(ok), "iframe: cookie set");
  assert.ok(cookieOf(await call(`/?preview=1&pt=${t}`)), "no header (old browser, curl): cookie set");
  for (const dest of ["document", "empty", "frame", "object", "embed", "image", "script", ""]) {
    const r = await call(`/?preview=1&pt=${t}`, undefined, undefined, { "sec-fetch-dest": dest });
    assert.equal(r.status, 303, `dest=${dest}`);
    assert.equal(r.headers.get("location"), "https://danfo-strength.sites.test/?preview=1", `dest=${dest}`);
    assert.ok(!r.headers.get("set-cookie"), `dest=${dest}: no cookie`);
    hardened(r);
    noToken(r, t);
    const draft = await call("/?preview=1", undefined, `luran_pv=${t}`, { "sec-fetch-dest": dest });
    assert.ok(!isPreviewRewrite(draft), `dest=${dest}: a cookie opened in a tab shows no draft`);
  }
});

test("by default a token can be exchanged again (the editor may reload the frame with the same link)", async () => {
  const t = mint({ jti: "again" });
  for (let i = 0; i < 3; i++) assert.ok(cookieOf(await call(`/?preview=1&pt=${t}`)), `exchange ${i + 1}`);
});

test("PREVIEW_SINGLE_USE=1: the first exchange wins, a replay gets the normal page, reloads on the cookie keep working", async () => {
  const guard = await import("@/api/preview-guard");
  guard.resetPreviewJtis();
  process.env.PREVIEW_SINGLE_USE = "1";
  try {
    const t = mint({ jti: "once" });
    const first = await call(`/?preview=1&pt=${t}`, undefined, undefined, { "sec-fetch-dest": "iframe" });
    const cookie = cookieOf(first);
    assert.ok(cookie, "first exchange sets the cookie");
    const replay = await call(`/?preview=1&pt=${t}`, undefined, undefined, { "sec-fetch-dest": "iframe" });
    assert.equal(replay.status, 303);
    assert.ok(!replay.headers.get("set-cookie"), "replay: no cookie");
    hardened(replay);
    noToken(replay, t);
    for (let i = 0; i < 3; i++) {
      const reload = await call("/about?preview=1", undefined, `luran_pv=${cookie}`, { "sec-fetch-dest": "iframe" });
      assert.ok(isPreviewRewrite(reload), `reload ${i + 1} on the cookie still shows the draft`);
    }
    assert.ok(cookieOf(await call(`/?preview=1&pt=${mint({ jti: "other" })}`)), "a fresh token (the editor mints one per load) is unaffected");
    const wrongDest = await call(`/?preview=1&pt=${mint({ jti: "tab" })}`, undefined, undefined, { "sec-fetch-dest": "document" });
    assert.ok(!cookieOf(wrongDest));
    assert.ok(cookieOf(await call(`/?preview=1&pt=${mint({ jti: "tab" })}`, undefined, undefined, { "sec-fetch-dest": "iframe" })), "a refused attempt does not burn the token");
  } finally {
    delete process.env.PREVIEW_SINGLE_USE;
    guard.resetPreviewJtis();
  }
});

test("jti memory: remembered until expiry, bounded, replay refused", async () => {
  const { claimPreviewJti, resetPreviewJtis } = await import("@/api/preview-guard");
  resetPreviewJtis();
  assert.equal(claimPreviewJti("a", 1000, 900), true);
  assert.equal(claimPreviewJti("a", 1000, 950), false, "replay inside the token's life");
  assert.equal(claimPreviewJti("b", 2000, 1001), true, "an expired entry is dropped on the next claim");
  assert.equal(claimPreviewJti("a", 3000, 1002), true, "...so memory does not grow without bound");
  for (let i = 0; i < 6000; i++) claimPreviewJti(`n${i}`, 9999, 1003);
  assert.equal(claimPreviewJti("n5999", 9999, 1003), false, "the newest entries are kept at the cap");
  resetPreviewJtis();
});

test("every response to ?preview=1 is private, no-store: the draft, every refusal, and the published fallback", async () => {
  const t = mint();
  const cases: [string, Response][] = [
    ["draft", await call("/about?preview=1", undefined, `luran_pv=${t}`, { "sec-fetch-dest": "iframe" })],
    ["no cookie: the published page", await call("/about?preview=1", undefined, undefined, { "sec-fetch-dest": "iframe" })],
    ["forged cookie: the published page", await call("/about?preview=1", undefined, `luran_pv=${tamper(t)}`, { "sec-fetch-dest": "iframe" })],
    ["cookie but a top-level load: the published page", await call("/about?preview=1", undefined, `luran_pv=${t}`, { "sec-fetch-dest": "document" })],
    ["no iframe header at all, no cookie", await call("/?preview=1")],
    ["unknown host", await call("/?preview=1", "nobody-here.sites.test")],
  ];
  for (const [label, r] of cases) {
    assert.equal(r.headers.get("cache-control"), "private, no-store", label);
    assert.equal(r.headers.get("referrer-policy"), "no-referrer", label);
    assert.match(r.headers.get("x-robots-tag") ?? "", /noindex/, label);
  }
  const plain = await call("/about");
  assert.notEqual(plain.headers.get("cache-control"), "private, no-store", "a normal public page keeps its own caching");
  const lookalike = await call("/about?preview=2");
  assert.notEqual(lookalike.headers.get("cache-control"), "private, no-store", "only preview=1 asks for a draft");
});

// --- the QA worker's narrow exception to Sec-Fetch-Dest ------------------------------------------------------------

const QA_SECRET = "qa-secret-for-tests-0123456789abcdef";
const DOC = { "sec-fetch-dest": "document" };

test("the QA worker may redeem a token and load the draft as a top-level document, only with the secret AND a valid token", async () => {
  process.env.QA_RENDER_SECRET = `${"old-secret-for-tests-0123456789abcdef"},${QA_SECRET}`; // a rotation overlap
  try {
    const t = mint({ ver: "ver_9" });
    const qa = { ...DOC, "x-luran-qa": QA_SECRET };
    const ex = await call(`/?preview=1&pt=${t}`, undefined, undefined, qa);
    const cookie = cookieOf(ex);
    assert.ok(cookie, "the exchange works for a document load that carries the secret");
    const served = await call("/about?preview=1", undefined, `luran_pv=${cookie}`, qa);
    assert.ok(isPreviewRewrite(served), "the draft is served to the worker");
    assert.equal(served.headers.get("x-middleware-request-x-luran-preview-ver"), "ver_9", "the version comes from the token");
    assert.equal(served.headers.get("x-middleware-request-x-luran-qa"), null, "the secret is not passed on to the page");
    assert.equal(served.headers.get("cache-control"), "private, no-store");

    // the secret alone shows nothing: no cookie, no token, a forged token, another site's token, an expired one
    for (const [label, r] of [
      ["no token or cookie", await call("/about?preview=1", undefined, undefined, qa)],
      ["forged cookie", await call("/about?preview=1", undefined, `luran_pv=${tamper(t)}`, qa)],
      ["another site's token", await call("/about?preview=1", undefined, `luran_pv=${mint({ sub: "someone-else" })}`, qa)],
      ["expired token", await call("/about?preview=1", undefined, `luran_pv=${mint({ exp: now() - 10 })}`, qa)],
    ] as const) assert.ok(!isPreviewRewrite(r), `${label}: not a draft`);
    assert.equal(cookieOf(await call(`/?preview=1&pt=${tamper(t)}`, undefined, undefined, qa)), undefined, "a forged token earns no cookie");

    // without the secret, or with the wrong one, a document load is refused exactly as before
    for (const [label, headers] of [["no secret", DOC], ["wrong secret", { ...DOC, "x-luran-qa": "x".repeat(40) }], ["empty secret", { ...DOC, "x-luran-qa": "" }]] as const) {
      assert.equal(cookieOf(await call(`/?preview=1&pt=${mint()}`, undefined, undefined, headers)), undefined, `${label}: no cookie`);
      assert.ok(!isPreviewRewrite(await call("/about?preview=1", undefined, `luran_pv=${cookie}`, headers)), `${label}: no draft`);
    }
    // the old secret of a rotation still works, and the header does nothing on a published page
    assert.ok(cookieOf(await call(`/?preview=1&pt=${mint()}`, undefined, undefined, { ...DOC, "x-luran-qa": "old-secret-for-tests-0123456789abcdef" })));
    const pub = await call("/about", undefined, undefined, qa);
    assert.ok(!isPreviewRewrite(pub));
    assert.equal(pub.headers.get("x-middleware-request-x-luran-qa"), null);
  } finally {
    delete process.env.QA_RENDER_SECRET;
  }
});

test("the QA exception is off when no secret is configured or the configured one is too short to be a secret", async () => {
  const t = mint();
  const qa = { ...DOC, "x-luran-qa": "short" };
  for (const configured of [undefined, "", "short", "   ,  "]) {
    if (configured === undefined) delete process.env.QA_RENDER_SECRET;
    else process.env.QA_RENDER_SECRET = configured;
    assert.equal(cookieOf(await call(`/?preview=1&pt=${t}`, undefined, undefined, qa)), undefined, `configured=${JSON.stringify(configured)}`);
  }
  delete process.env.QA_RENDER_SECRET;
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
