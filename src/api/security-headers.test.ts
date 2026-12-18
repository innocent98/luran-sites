import { test } from "node:test";
import assert from "node:assert/strict";
import { tenantCsp, tenantHeaders } from "./security-headers";

test("tenant CSP: no third-party script origin except the configured Luran widget hosts", () => {
  const csp = tenantCsp();
  const script = csp.split("; ").find((d) => d.startsWith("script-src"))!;
  assert.match(script, /'self'/);
  assert.doesNotMatch(script, /unsafe-eval|\*| http:/);
  assert.match(script, /https:\/\/cdn\.luranai\.com/);
  for (const d of ["object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'", "default-src 'self'"]) assert.ok(csp.includes(d), d);
});

test("tenant CSP: LURAN_WIDGET_ORIGINS accepts https origins only", () => {
  const prev = process.env.LURAN_WIDGET_ORIGINS;
  process.env.LURAN_WIDGET_ORIGINS = "https://cdn.example.test http://evil.test https://a.test/path javascript:alert(1) https://ok.test:8443";
  try {
    const csp = tenantCsp();
    assert.match(csp, /https:\/\/cdn\.example\.test/);
    assert.match(csp, /https:\/\/ok\.test:8443/);
    assert.doesNotMatch(csp, /evil|a\.test|javascript/);
  } finally {
    if (prev === undefined) delete process.env.LURAN_WIDGET_ORIGINS;
    else process.env.LURAN_WIDGET_ORIGINS = prev;
  }
});

test("tenant headers always forbid framing", () => {
  const h = tenantHeaders();
  assert.equal(h["x-frame-options"], "DENY");
  assert.match(h["content-security-policy"], /frame-ancestors 'none'/);
});
