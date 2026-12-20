import { test } from "node:test";
import assert from "node:assert/strict";
import { assertBootEnv, checkProductionEnv, type Env } from "./production-env";

// Two different 64-character hex-looking strings built at run time: fixtures, not secrets (and nothing for a secret scanner to match).
const fake = (step: number) => Array.from({ length: 64 }, (_, i) => "0123456789abcdef"[(i * step + 3) % 16]).join("");
const KEY = fake(7);
const SECRET = fake(5);

const good = (): Env => ({
  NODE_ENV: "production",
  LURAN_API_BASE: "http://api:8000/api/v1",
  RENDERER_KEY: KEY,
  REVALIDATE_SECRET: SECRET,
  SITES_DOMAIN: "staging-sites.luranai.com",
  RENDERER_CLIENT_IP_HEADER: "x-real-ip",
  RENDERER_HOSTS: "renderer",
});

const names = (env: Env) => checkProductionEnv(env).problems.map((p) => p.name).sort();
const quiet = () => {};

test("a complete staging environment passes", () => {
  assert.deepEqual(checkProductionEnv(good()).problems, []);
  assert.doesNotThrow(() => assertBootEnv(good(), quiet));
});

test("an empty production environment is refused, naming every missing setting", () => {
  assert.throws(() => assertBootEnv({ NODE_ENV: "production" }, quiet), /Refusing to start/);
  assert.deepEqual(names({ NODE_ENV: "production" }), ["LURAN_API_BASE", "RENDERER_CLIENT_IP_HEADER", "RENDERER_KEY", "REVALIDATE_SECRET", "SITES_DOMAIN"]);
});

test("each required setting is individually enforced", () => {
  for (const name of ["LURAN_API_BASE", "RENDERER_KEY", "REVALIDATE_SECRET", "SITES_DOMAIN", "RENDERER_CLIENT_IP_HEADER"]) {
    const env = good();
    delete env[name];
    assert.deepEqual(names(env), [name], name);
    env[name] = "   ";
    assert.deepEqual(names(env), [name], `${name} blank`);
  }
});

test("secrets: short, placeholder, mock, low-variety and shared values are refused", () => {
  for (const bad of ["short", "x".repeat(40), "changeme-changeme-changeme-changeme", "mock-renderer-key-mock-renderer-key", "s3cret-test-s3cret-test-s3cret-test", "<paste-a-64-char-secret-here-please-ok>", "${RENDERER_KEY_FROM_ENV_FILE_GOES_HERE}", "your_secret_goes_here_0123456789abcdef"]) {
    assert.deepEqual(names({ ...good(), RENDERER_KEY: bad }), ["RENDERER_KEY"], bad);
    assert.deepEqual(names({ ...good(), REVALIDATE_SECRET: bad }), ["REVALIDATE_SECRET"], bad);
  }
  assert.deepEqual(names({ ...good(), REVALIDATE_SECRET: KEY }), ["REVALIDATE_SECRET"]);
});

test("the API base must be a real, non-loopback URL ending /api/v1 without credentials", () => {
  for (const bad of ["not a url", "ftp://api/api/v1", "http://127.0.0.1:4010/api/v1", "http://localhost:8000/api/v1", "https://u:p@api.luranai.com/api/v1", "https://api.luranai.com", "https://api.luranai.com/api/v1?x=1", "https://api.luranai.com/api/v1/sites"]) {
    assert.deepEqual(names({ ...good(), LURAN_API_BASE: bad }), ["LURAN_API_BASE"], bad);
  }
  for (const ok of ["https://staging-api.luranai.com/api/v1", "https://staging-api.luranai.com/api/v1/", "http://api:8000/api/v1"]) {
    assert.deepEqual(names({ ...good(), LURAN_API_BASE: ok }), [], ok);
  }
});

test("the sites domain is a bare hostname, never a URL, wildcard, port or loopback", () => {
  for (const bad of ["localhost", "https://staging-sites.luranai.com", "*.staging-sites.luranai.com", "staging-sites.luranai.com:3000", "staging-sites.luranai.com/", "sites", "foo.localhost", "127.0.0.1"]) {
    assert.deepEqual(names({ ...good(), SITES_DOMAIN: bad }), ["SITES_DOMAIN"], bad);
  }
  assert.deepEqual(names({ ...good(), SITES_DOMAIN: "Staging-Sites.LuranAI.com" }), []); // case is normalised by the renderer
});

test("the client-IP header must be a header NAME, and not a renderer-to-API header", () => {
  for (const bad of ["1.2.3.4", "x real ip", "x_real_ip", "X-Luran-Client-Ip", "x-renderer-key"]) {
    assert.deepEqual(names({ ...good(), RENDERER_CLIENT_IP_HEADER: bad }), ["RENDERER_CLIENT_IP_HEADER"], bad);
  }
  for (const ok of ["x-real-ip", "CF-Connecting-IP", "x-forwarded-for"]) assert.deepEqual(names({ ...good(), RENDERER_CLIENT_IP_HEADER: ok }), [], ok);
});

test("development-only switches are refused in production", () => {
  for (const flag of ["PREVIEW_ALLOW_UNSIGNED", "SITES_INSECURE_ORIGIN", "LURAN_ALLOW_DEMO_WIDGET", "EDITOR_ENABLED"]) {
    assert.deepEqual(names({ ...good(), [flag]: "1" }), [flag], flag);
    assert.deepEqual(names({ ...good(), [flag]: "0" }), [], `${flag}=0 is off`);
  }
  assert.deepEqual(names({ ...good(), SITES_SOURCE: "disk" }), ["SITES_SOURCE"]);
  assert.deepEqual(names({ ...good(), SITES_SOURCE: "api" }), []);
  assert.deepEqual(names({ ...good(), EDITOR_TOKEN: "abc" }), ["EDITOR_TOKEN"]);
});

test("the error names settings and rules but never a value", () => {
  const env = { ...good(), RENDERER_KEY: "changeme-changeme-changeme-changeme-XYZ", LURAN_API_BASE: "https://user:hunter2@api.luranai.com/api/v1" };
  let message = "";
  try {
    assertBootEnv(env, quiet);
  } catch (e) {
    message = (e as Error).message;
  }
  assert.match(message, /RENDERER_KEY/);
  assert.match(message, /LURAN_API_BASE/);
  assert.doesNotMatch(message, /changeme|hunter2|XYZ/);
});

test("the check is a no-op outside production and during the image build", () => {
  assert.doesNotThrow(() => assertBootEnv({ NODE_ENV: "development" }, quiet));
  assert.doesNotThrow(() => assertBootEnv({ NODE_ENV: "test" }, quiet));
  assert.doesNotThrow(() => assertBootEnv({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" }, quiet));
});

test("local-verify mode needs an EXPLICIT loopback SITES_DOMAIN and says so loudly", () => {
  const logged: string[] = [];
  assert.doesNotThrow(() => assertBootEnv({ NODE_ENV: "production", LURAN_LOCAL_VERIFY: "1", SITES_DOMAIN: "localhost" }, (l) => logged.push(l)));
  assert.ok(logged.some((l) => l.includes("LOCAL VERIFY MODE") && l.includes("checks are OFF")), "it must log that the checks are off");
  assert.doesNotThrow(() => assertBootEnv({ NODE_ENV: "production", LURAN_LOCAL_VERIFY: "1", SITES_DOMAIN: "127.0.0.1" }, quiet));
  assert.doesNotThrow(() => assertBootEnv({ NODE_ENV: "production", LURAN_LOCAL_VERIFY: "1", SITES_DOMAIN: "sites.localhost" }, quiet));
});

test("local-verify mode is NOT a one-variable off switch", () => {
  // SITES_DOMAIN unset (a deployment that lost its settings) or empty or a real domain: still refused.
  assert.throws(() => assertBootEnv({ NODE_ENV: "production", LURAN_LOCAL_VERIFY: "1" }, quiet), /SITES_DOMAIN/);
  assert.throws(() => assertBootEnv({ NODE_ENV: "production", LURAN_LOCAL_VERIFY: "1", SITES_DOMAIN: "" }, quiet), /SITES_DOMAIN/);
  assert.throws(() => assertBootEnv({ ...good(), RENDERER_KEY: "short", LURAN_LOCAL_VERIFY: "1" }, quiet), /RENDERER_KEY/);
  assert.throws(() => assertBootEnv({ ...good(), LURAN_LOCAL_VERIFY: "1", SITES_DOMAIN: "staging-sites.luranai.com", REVALIDATE_SECRET: "" }, quiet), /REVALIDATE_SECRET/);
});

test("beyrictech.com and its subdomains are refused as the sites domain", () => {
  for (const d of ["beyrictech.com", "sites.beyrictech.com", "A.B.BeyricTech.com"]) {
    const r = checkProductionEnv({ ...good(), SITES_DOMAIN: d });
    assert.ok(r.problems.some((p) => p.name === "SITES_DOMAIN" && /beyrictech/.test(p.rule)), d);
  }
  // look-alikes that merely contain the string are different domains and stay allowed
  for (const d of ["notbeyrictech.com", "beyrictech.com.example.org", "beyrictech.co"]) {
    assert.deepEqual(checkProductionEnv({ ...good(), SITES_DOMAIN: d }).problems, [], d);
  }
});

test("missing preview settings are warnings, not failures", () => {
  const logged: string[] = [];
  assertBootEnv(good(), (l) => logged.push(l));
  assert.ok(logged.some((l) => l.includes("PREVIEW_PUBLIC_KEY")));
  assert.ok(logged.every((l) => !l.includes(KEY) && !l.includes(SECRET)));
});

test("PREVIEW_FRAME_ANCESTORS must be a list of https origins", () => {
  for (const ok of ["https://app.example.test", "https://a.example.test https://b.example.test:8443"]) assert.deepEqual(names({ ...good(), PREVIEW_FRAME_ANCESTORS: ok }), [], ok);
  for (const bad of ["https://a.test; script-src *", "*", "http://a.test", "https://*.a.test", "https://a.test/x", "'self'"]) assert.deepEqual(names({ ...good(), PREVIEW_FRAME_ANCESTORS: bad }), ["PREVIEW_FRAME_ANCESTORS"], bad);
});
