// Run: npx tsx --test "src/secure/*.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import { secureHeaders } from "./headers";

test("the headers of the secure address are exactly these", () => {
  assert.deepEqual(secureHeaders(), {
    "content-security-policy":
      "default-src 'none'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src https://res.cloudinary.com https://images.unsplash.com https://cdn.pixabay.com; form-action 'self' https://checkout.paystack.com; base-uri 'none'; frame-ancestors 'none'",
    "cross-origin-opener-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex",
  });
});

test("nothing from the environment can loosen them", () => {
  const before = secureHeaders();
  process.env.LURAN_WIDGET_CHAT_ORIGIN = "https://chat.example.test";
  process.env.LURAN_WIDGET_ORIGINS = "https://cdn.example.test";
  process.env.PREVIEW_FRAME_ANCESTORS = "https://app.example.test";
  assert.deepEqual(secureHeaders(), before);
});
