import assert from "node:assert/strict";
import { test } from "node:test";
import { checkContactLink } from "./link-rules";

test("contact links: tel, mailto and WhatsApp well-formedness", () => {
  assert.deepEqual(checkContactLink("tel:+2348012345678"), { ok: true });
  assert.equal(checkContactLink("tel:call-me")!.ok, false);
  assert.equal(checkContactLink("tel:123")!.ok, false);
  assert.deepEqual(checkContactLink("mailto:hello@shop.example"), { ok: true });
  assert.equal(checkContactLink("mailto:not an email")!.ok, false);
  assert.deepEqual(checkContactLink("https://wa.me/2348012345678?text=Hi"), { ok: true });
  assert.equal(checkContactLink("https://wa.me/+2348012345678")!.ok, false);
  assert.equal(checkContactLink("https://wa.me/")!.ok, false);
  assert.equal(checkContactLink("https://example.com/"), null);
  assert.equal(checkContactLink("/relative"), null);
});
