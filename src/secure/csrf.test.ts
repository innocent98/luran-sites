// Run: npx tsx --test "src/secure/*.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import { CSRF_COOKIE, csrfCookie, csrfMatches, newCsrfToken, readCsrfCookie, sameSecureOrigin } from "./csrf";

const HOST = "shop--secure.sites.test";
const headers = (h: Record<string, string>) => new Headers(h);

test("tokens are random, 32 bytes, base64url", () => {
  const a = newCsrfToken();
  assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, newCsrfToken());
});

test("the cookie is __Host- prefixed, HttpOnly, Secure, SameSite=Lax and host-only", () => {
  const t = newCsrfToken();
  const c = csrfCookie(t);
  assert.equal(CSRF_COOKIE, "__Host-luran_csrf");
  assert.ok(c.startsWith(`__Host-luran_csrf=${t}; `), c);
  for (const attr of ["Path=/", "HttpOnly", "Secure", "SameSite=Lax"]) assert.ok(c.split("; ").includes(attr), attr);
  assert.ok(!/Domain=/i.test(c), "a __Host- cookie has no Domain");
  assert.throws(() => csrfCookie("x; Domain=sites.test"));
});

test("the cookie and the field must both be there and be the same", () => {
  const t = newCsrfToken();
  const header = `other=1; __Host-luran_csrf=${t}; z=2`;
  assert.equal(readCsrfCookie(header), t);
  assert.equal(csrfMatches(header, t), true);
  for (const field of [newCsrfToken(), "", t.slice(1), `${t}x`, null, undefined, 1]) assert.equal(csrfMatches(header, field), false, String(field));
  for (const h of [null, "", "luran_csrf=" + t, "__Host-luran_csrf=", "__Host-luran_csrf=short"]) assert.equal(csrfMatches(h, t), false, String(h));
  assert.equal(csrfMatches("__Host-luran_csrf=", ""), false, "two empty values never match");
});

// The cookie and the field (above) are always required; these two headers can only refuse.
test("Sec-Fetch-Site, when present, must be same-origin", () => {
  const origin = `https://${HOST}`;
  assert.equal(sameSecureOrigin(headers({ origin, "sec-fetch-site": "same-origin" }), HOST), true);
  for (const site of ["cross-site", "same-site", "none", ""]) {
    for (const o of [origin, "null"]) assert.equal(sameSecureOrigin(headers({ origin: o, "sec-fetch-site": site }), HOST), false, `${o} ${site}`);
    assert.equal(sameSecureOrigin(headers({ "sec-fetch-site": site }), HOST), false, site);
  }
});

test("Origin, when present and not null, must be this secure origin", () => {
  assert.equal(sameSecureOrigin(headers({ origin: `https://${HOST}` }), HOST), true);
  for (const origin of ["https://shop.sites.test", "https://evil.example", `http://${HOST}`, `https://${HOST}.evil.example`, `https://${HOST}:8443`, `https://${HOST}, https://${HOST}`, "garbage", "NULL", ""]) {
    assert.equal(sameSecureOrigin(headers({ origin }), HOST), false, origin);
    assert.equal(sameSecureOrigin(headers({ origin, "sec-fetch-site": "same-origin" }), HOST), false, origin);
  }
});

// The secure pages send `Referrer-Policy: no-referrer`, under which a browser posts a form with `Origin: null`, and not every
// browser sends Sec-Fetch-Site. The token in the cookie and the field is what stands then.
test("Origin null or absent passes without Sec-Fetch-Site", () => {
  assert.equal(sameSecureOrigin(headers({ origin: "null", "sec-fetch-site": "same-origin" }), HOST), true);
  assert.equal(sameSecureOrigin(headers({ origin: "null" }), HOST), true);
  assert.equal(sameSecureOrigin(headers({ "sec-fetch-site": "same-origin" }), HOST), true);
  assert.equal(sameSecureOrigin(headers({}), HOST), true);
});
