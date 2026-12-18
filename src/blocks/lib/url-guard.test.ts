// Run: npx tsx --test src/blocks/lib/*.test.ts   (node:test, no extra dependencies)
import { test } from "node:test";
import assert from "node:assert/strict";
import { isExternalHref, safeHref, safeImageSrc, safeWhatsappNumber, telHref } from "./url-guard";

test("safeHref allows https, relative paths, anchors, mailto and tel", () => {
  for (const ok of [
    "https://example.com/a?b=1#c",
    "/shop",
    "/shop#new",
    "#contact",
    "mailto:hello@example.com",
    "tel:+2348100000001",
  ]) {
    assert.equal(safeHref(ok), ok, ok);
  }
});

test("safeHref rejects script-capable and ambiguous schemes", () => {
  for (const bad of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "http://example.com", // plain http is not allowed
    "//evil.example/x", // protocol-relative
    "/\\evil.example", // backslash trick
    "/ok\nSet-Cookie: x=1", // control character
    "https://exa mple.com", // whitespace
    "",
    " https://example.com",
  ]) {
    assert.equal(safeHref(bad), null, JSON.stringify(bad));
  }
});

test("safeHref rejects non-strings and over-long values", () => {
  for (const v of [undefined, null, 42, {}, ["https://example.com"]]) assert.equal(safeHref(v), null);
  assert.equal(safeHref("https://example.com/" + "a".repeat(1001)), null);
});

test("safeImageSrc is stricter than safeHref: https or relative only", () => {
  assert.equal(safeImageSrc("https://cdn.example.com/a.jpg"), "https://cdn.example.com/a.jpg");
  assert.equal(safeImageSrc("/assets/site/hero.svg"), "/assets/site/hero.svg");
  for (const bad of ["#x", "mailto:a@b.co", "tel:+23481000000", "data:image/svg+xml;base64,AAAA", "javascript:1", "//x.co/a.jpg"]) {
    assert.equal(safeImageSrc(bad), null, bad);
  }
});

test("isExternalHref is true only for absolute https links", () => {
  assert.equal(isExternalHref("https://example.com"), true);
  assert.equal(isExternalHref("HTTPS://example.com"), true);
  for (const h of ["/shop", "#a", "mailto:a@b.co", "tel:+23481000000"]) assert.equal(isExternalHref(h), false);
});

test("safeWhatsappNumber takes digits only, 8 to 15 long", () => {
  assert.equal(safeWhatsappNumber("2348100000001"), "2348100000001");
  for (const bad of ["+2348100000001", "234 810 000 0001", "1234567", "1234567890123456", "abc12345678", 2348100000001, undefined]) {
    assert.equal(safeWhatsappNumber(bad), null, String(bad));
  }
});

test("telHref normalises a human phone number and refuses junk", () => {
  assert.equal(telHref("+234 810 000 0001"), "tel:+2348100000001");
  assert.equal(telHref("(0810) 000-0001"), "tel:08100000001");
  for (const bad of ["call me", "12", "", "+", "javascript:1", undefined, null]) assert.equal(telHref(bad), null, String(bad));
});
