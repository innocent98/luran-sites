import { test } from "node:test";
import assert from "node:assert/strict";
import { bundleHeaders, bundlePreviewHeaders, previewHeaders, specTenantCsp as tenantCsp, tenantCsp as bundleCsp, tenantHeaders } from "./security-headers";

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

// ---------------------------------------------------------------- bundle sites (plan S2 T3)
const PINNED =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' https://res.cloudinary.com https://images.unsplash.com data:; connect-src 'self'; form-action 'self'; frame-src https://www.youtube-nocookie.com https://player.vimeo.com/video/ https://www.google.com/maps/; base-uri 'none'; object-src 'none'; frame-ancestors 'none'";

test("bundle CSP is exactly the pinned string", () => {
  const prev = process.env.LURAN_WIDGET_CHAT_ORIGIN;
  delete process.env.LURAN_WIDGET_CHAT_ORIGIN;
  try {
    assert.equal(bundleCsp(), PINNED);
  } finally {
    if (prev !== undefined) process.env.LURAN_WIDGET_CHAT_ORIGIN = prev;
  }
});

test("bundle CSP: script-src is 'self' only, no unsafe-inline or unsafe-eval anywhere in it", () => {
  const script = bundleCsp().split("; ").find((d) => d.startsWith("script-src"))!;
  assert.equal(script, "script-src 'self'");
  assert.doesNotMatch(bundleCsp(), /unsafe-eval/);
  assert.ok(!bundleCsp().split("; ").filter((d) => !d.startsWith("style-src")).some((d) => d.includes("unsafe-inline")));
});

test("bundle CSP: the only addition is the widget chat origin in frame-src, https origins only", () => {
  const prev = process.env.LURAN_WIDGET_CHAT_ORIGIN;
  try {
    process.env.LURAN_WIDGET_CHAT_ORIGIN = "https://chat.example.test";
    assert.equal(bundleCsp(), PINNED.replace("https://www.google.com/maps/;", "https://www.google.com/maps/ https://chat.example.test;"));
    for (const bad of ["http://chat.example.test", "https://a.test/path", "javascript:alert(1)", "*", "https://x.test; script-src *"]) {
      process.env.LURAN_WIDGET_CHAT_ORIGIN = bad;
      assert.equal(bundleCsp(), PINNED, bad);
    }
  } finally {
    if (prev === undefined) delete process.env.LURAN_WIDGET_CHAT_ORIGIN;
    else process.env.LURAN_WIDGET_CHAT_ORIGIN = prev;
  }
});

test("bundle headers carry the CSP in every environment, plus the usual hardening", () => {
  const h = bundleHeaders();
  assert.equal(h["content-security-policy"], bundleCsp());
  assert.equal(h["x-frame-options"], "DENY");
  assert.equal(h["x-content-type-options"], "nosniff");
});

test("bundle preview: same CSP but only the dashboard origins may frame it; never cached", () => {
  const prev = process.env.PREVIEW_FRAME_ANCESTORS;
  process.env.PREVIEW_FRAME_ANCESTORS = "https://app.example.test";
  try {
    const h = bundlePreviewHeaders();
    assert.equal(h["content-security-policy"], bundleCsp().replace("frame-ancestors 'none'", "frame-ancestors https://app.example.test"));
    assert.equal(h["x-frame-options"], undefined, "X-Frame-Options would forbid the dashboard frame");
    assert.match(h["cache-control"], /no-store/);
    assert.match(h["x-robots-tag"], /noindex/);
    delete process.env.PREVIEW_FRAME_ANCESTORS;
    assert.match(bundlePreviewHeaders()["content-security-policy"], /frame-ancestors (http:\/\/localhost:\*|'none')/);
  } finally {
    if (prev === undefined) delete process.env.PREVIEW_FRAME_ANCESTORS;
    else process.env.PREVIEW_FRAME_ANCESTORS = prev;
  }
});

test("bundle CSP: frame-src is never anything but the two video players, google maps and the one configured chat origin", () => {
  const prev = process.env.LURAN_WIDGET_CHAT_ORIGIN;
  const frameSrc = () => /(?:^|; )frame-src ([^;]*)/.exec(bundleCsp())![1].split(" ");
  try {
    const base = ["https://www.youtube-nocookie.com", "https://player.vimeo.com/video/", "https://www.google.com/maps/"];
    delete process.env.LURAN_WIDGET_CHAT_ORIGIN;
    assert.deepEqual(frameSrc(), base);
    process.env.LURAN_WIDGET_CHAT_ORIGIN = "https://chat.example.test:8443";
    assert.deepEqual(frameSrc(), [...base, "https://chat.example.test:8443"]);
    // Nothing else can get in, whatever the variable holds: wildcards, lists, paths, other schemes, injected directives.
    for (const bad of ["https://*.example.test", "https://a.test https://b.test", "https://a.test/", "https://a.test/x", "http://a.test", "data:", "'self'", "https://", "https://a.test;", "https://a.test\nscript-src *", "https://a_b.test", ""]) {
      process.env.LURAN_WIDGET_CHAT_ORIGIN = bad;
      assert.deepEqual(frameSrc(), base, JSON.stringify(bad));
      assert.equal(bundleCsp(), PINNED, "unset or invalid: exactly the pinned string");
    }
  } finally {
    if (prev === undefined) delete process.env.LURAN_WIDGET_CHAT_ORIGIN;
    else process.env.LURAN_WIDGET_CHAT_ORIGIN = prev;
  }
});

test("PREVIEW_FRAME_ANCESTORS is a list of https origins; anything else fails closed to 'none'", () => {
  const prev = process.env.PREVIEW_FRAME_ANCESTORS;
  const csp = () => bundlePreviewHeaders()["content-security-policy"].match(/frame-ancestors ([^;]*)$/)![1];
  const old = () => previewHeaders()["content-security-policy"];
  try {
    process.env.PREVIEW_FRAME_ANCESTORS = "https://app.example.test";
    assert.equal(csp(), "https://app.example.test");
    process.env.PREVIEW_FRAME_ANCESTORS = "https://app.example.test https://staging-app.example.test:8443";
    assert.equal(csp(), "https://app.example.test https://staging-app.example.test:8443");
    assert.equal(old(), "frame-ancestors https://app.example.test https://staging-app.example.test:8443");
    for (const bad of ["https://app.example.test; script-src *", "https://app.example.test\nx", "https://app.example.test 'self'", "*", "https://*.example.test", "http://app.example.test", "https://app.example.test/path", "https://app.example.test,https://b.test", "data:", "'none' https://a.test"]) {
      process.env.PREVIEW_FRAME_ANCESTORS = bad;
      assert.equal(csp(), "'none'", JSON.stringify(bad));
      assert.equal(old(), "frame-ancestors 'none'", JSON.stringify(bad));
    }
  } finally {
    if (prev === undefined) delete process.env.PREVIEW_FRAME_ANCESTORS;
    else process.env.PREVIEW_FRAME_ANCESTORS = prev;
  }
});
