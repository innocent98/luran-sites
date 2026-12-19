import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { verifyPreviewToken } from "./preview-token";

const kp = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const ring = new Map<string, KeyObject>([["k1", createPublicKey(kp.publicKey.export({ type: "spki", format: "pem" }))]]);
const NOW = 1_800_000_000_000;
const sec = NOW / 1000;
const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

function mint(over: Record<string, unknown> = {}, header: Record<string, unknown> = {}, key = kp.privateKey) {
  const h = enc({ alg: "EdDSA", typ: "luran-preview", kid: "k1", ...header });
  const c = enc({ iss: "luran-api", aud: "luran-renderer-preview", sub: "site_a", ver: "ver_a_1", iat: sec - 5, exp: sec + 600, jti: "j1", ...over });
  return `${h}.${c}.${sign(null, Buffer.from(`${h}.${c}`), key).toString("base64url")}`;
}
const check = (t: string, siteId = "site_a") => verifyPreviewToken(t, { siteId, now: NOW, keys: ring });

test("a valid token verifies and carries the version", () => {
  const r = check(mint());
  assert.ok(r.ok && r.claims.ver === "ver_a_1");
});

test("every way to be wrong is refused with a reason", () => {
  const cases: [string, string, string?][] = [
    ["expired", mint({ exp: sec - 1 }), "expired"],
    ["lifetime over 30 min", mint({ exp: sec + 1900, iat: sec - 5 }), "lifetime_too_long"],
    ["issued in the future", mint({ iat: sec + 500, exp: sec + 700 }), "issued_in_future"],
    ["wrong audience", mint({ aud: "other" }), "bad_claims"],
    ["wrong issuer", mint({ iss: "evil" }), "bad_claims"],
    ["different site", mint({ sub: "site_b" }), "wrong_site"],
    ["signed by another key", mint({}, {}, other.privateKey), "bad_signature"],
    ["unknown kid", mint({}, { kid: "zzz" }), "unknown_key"],
    ["alg none", `${enc({ alg: "none", typ: "luran-preview" })}.${enc({ sub: "site_a" })}.`, "bad_header"],
    ["alg HS256", mint({}, { alg: "HS256" }), "bad_header"],
    ["wrong typ", mint({}, { typ: "JWT" }), "bad_header"],
    ["not a jwt", "abc", "malformed"],
    ["garbage parts", "a.b.c", "malformed"],
    ["version with a slash", mint({ ver: "../x" }), "bad_claims"],
  ];
  for (const [name, token, reason] of cases) {
    const r = check(token);
    assert.equal(r.ok, false, name);
    if (!r.ok) assert.equal(r.reason, reason, name);
  }
  const tampered = mint().split(".");
  tampered[1] = enc({ iss: "luran-api", aud: "luran-renderer-preview", sub: "site_a", ver: "ver_other", iat: sec - 5, exp: sec + 600, jti: "j1" });
  assert.equal(check(tampered.join(".")).ok, false, "payload tampering breaks the signature");
});

test("PREVIEW_PUBLIC_KEY (one PEM, newlines escaped as the env file holds it) verifies a token that carries a kid", () => {
  const saved = { one: process.env.PREVIEW_PUBLIC_KEY, many: process.env.PREVIEW_PUBLIC_KEYS };
  try {
    delete process.env.PREVIEW_PUBLIC_KEYS;
    process.env.PREVIEW_PUBLIC_KEY = kp.publicKey.export({ type: "spki", format: "pem" }).toString().trim().replace(/\n/g, "\\n");
    const fromEnv = (t: string) => verifyPreviewToken(t, { siteId: "site_a", now: NOW });
    assert.ok(fromEnv(mint({}, { kid: "k1" })).ok, "the API always sends a kid");
    assert.ok(fromEnv(mint({}, { kid: "any-other-id" })).ok, "the single key is not tied to a kid");
    const wrong = fromEnv(mint({}, {}, other.privateKey));
    assert.ok(!wrong.ok && wrong.reason === "bad_signature");
    // with the keyed form only, an unknown kid is still refused
    delete process.env.PREVIEW_PUBLIC_KEY;
    process.env.PREVIEW_PUBLIC_KEYS = JSON.stringify({ k1: kp.publicKey.export({ type: "spki", format: "pem" }).toString() });
    const unknown = fromEnv(mint({}, { kid: "zzz" }));
    assert.ok(!unknown.ok && unknown.reason === "unknown_key");
    assert.ok(fromEnv(mint({}, { kid: "k1" })).ok);
  } finally {
    for (const [k, v] of [["PREVIEW_PUBLIC_KEY", saved.one], ["PREVIEW_PUBLIC_KEYS", saved.many]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
