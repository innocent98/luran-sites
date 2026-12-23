// Run: npx tsx --test src/parts/pay.test.ts
// The rules of paying in Node: what the buyer may type, where the browser may be sent, and how the return page polls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkoutBody, isReference, pollOrder, safePaystackUrl, serverFieldError, validateBuyer, POLL_INTERVAL_MS, POLL_MAX_MS, type FetchResult, type OrderStatus } from "./pay";
import { addLine, emptyCart } from "./cart";

const GOOD = { name: "Ada Obi", phone: "+234 801 234 5678", email: "ada@example.test", address: "12 Allen Avenue", note: "Call at the gate" };

test("validateBuyer accepts a complete buyer and trims it", () => {
  const r = validateBuyer({ ...GOOD, name: "  Ada Obi  ", address: "", note: "" });
  assert.ok(r.ok);
  assert.deepEqual(r.buyer, { name: "Ada Obi", phone: "+234 801 234 5678", email: "ada@example.test", address: "", note: "" });
});

test("validateBuyer: plain text under each bad field", () => {
  const r = validateBuyer({ name: " ", phone: "12", email: "nope", address: "x".repeat(501), note: "y".repeat(501) });
  assert.ok(!r.ok);
  assert.deepEqual(Object.keys(r.errors).sort(), ["address", "email", "name", "note", "phone"]);
  assert.equal(r.errors.name, "Enter your name.");
  assert.equal(r.errors.phone, "Enter a phone number with 7 to 15 digits.");
  assert.equal(r.errors.email, "Enter a valid email address.");
  for (const m of Object.values(r.errors)) assert.ok(!/[_<>]/.test(m!), "no codes in what the buyer reads");
});

test("validateBuyer: the email is required (Paystack needs one), the phone is digits and + ( ) - . and space only", () => {
  assert.equal((validateBuyer({ ...GOOD, email: "" }) as { errors: { email: string } }).errors.email.startsWith("Enter your email"), true);
  for (const phone of ["12345678901234567", "abc1234567", "123456", "+234-801-234-5678", "(0801) 234.5678"]) {
    const ok = validateBuyer({ ...GOOD, phone }).ok;
    assert.equal(ok, ["+234-801-234-5678", "(0801) 234.5678"].includes(phone), phone);
  }
  assert.ok(validateBuyer({ ...GOOD, name: "x".repeat(120) }).ok);
  assert.ok(!validateBuyer({ ...GOOD, name: "x".repeat(121) }).ok);
  assert.ok(validateBuyer({ ...GOOD, address: "x".repeat(500), note: "y".repeat(500) }).ok);
});

test("serverFieldError turns the API's field codes into words", () => {
  assert.equal(serverFieldError("name", "required"), "Enter your name.");
  assert.equal(serverFieldError("phone", "invalid"), "Enter a phone number with 7 to 15 digits.");
  assert.equal(serverFieldError("email", "weird_code"), "Please check this.");
});

test("checkoutBody sends offering ids and quantities and the buyer, never a price", () => {
  let c = addLine(emptyCart(), { id: "o1", name: "Shirt", price: { amount: 15000, currency: "NGN" } }, 2).cart;
  c = addLine(c, { id: "o2", name: "Cap", price: { amount: 3000, currency: "NGN" } }).cart;
  const v = validateBuyer({ ...GOOD, address: "", note: "" });
  assert.ok(v.ok);
  const body = checkoutBody(c, v.buyer);
  assert.deepEqual(body, { items: [{ offering_id: "o1", qty: 2 }, { offering_id: "o2", qty: 1 }], buyer: { name: "Ada Obi", phone: "+234 801 234 5678", email: "ada@example.test" } });
  assert.ok(!/15000|3000|NGN|price|amount/.test(JSON.stringify(body)));
});

test("safePaystackUrl: only https://checkout.paystack.com", () => {
  assert.equal(safePaystackUrl("https://checkout.paystack.com/abc123"), "https://checkout.paystack.com/abc123");
  assert.equal(safePaystackUrl("https://CHECKOUT.PAYSTACK.COM/abc123"), "https://checkout.paystack.com/abc123", "host is case-insensitive and normalised");
  assert.equal(safePaystackUrl("https://checkout.paystack.com/abc?x=1#y"), "https://checkout.paystack.com/abc?x=1#y");
  for (const bad of [
    "http://checkout.paystack.com/abc", // not https
    "javascript:alert(1)",
    "JaVaScRiPt://checkout.paystack.com/%0Aalert(1)",
    "data:text/html,<script>alert(1)</script>",
    "//checkout.paystack.com/abc", // no scheme
    "/abc",
    "checkout.paystack.com/abc",
    "https://evil.test/",
    "https://checkout.paystack.com.evil.test/abc", // the real name as a prefix
    "https://evilcheckout.paystack.com/abc",
    "https://paystack.com/abc", // right brand, wrong host
    "https://api.paystack.co/abc",
    "https://checkout.paystack.com@evil.test/abc", // the real name as user-info
    "https://evil.test/checkout.paystack.com",
    "https://evil.test/?u=https://checkout.paystack.com/",
    "https://user:pw@checkout.paystack.com/abc",
    "https://checkout.paystack.com:8443/abc",
    "https://checkout.paystack.com./abc", // trailing dot is another name
    "https://checkout.paystack.com/ab c",
    "https://checkout.paystack.com/abc\n",
    "https://checkout.paystack.com/" + "a".repeat(600),
    "",
    "   ",
    null,
    undefined,
    42,
    {},
    ["https://checkout.paystack.com/abc"],
  ]) {
    assert.equal(safePaystackUrl(bad as unknown), null, String(bad));
  }
});

test("safePaystackUrl: a backslash is read as a slash by the URL parser, so the host stays Paystack's and the result is the normalised, safe URL", () => {
  assert.equal(safePaystackUrl("https://checkout.paystack.com\\@evil.test/"), "https://checkout.paystack.com/@evil.test/");
});

test("isReference", () => {
  assert.ok(isReference("lo-a29b7ef23a5b9269ffce367362627cfc"));
  for (const bad of ["", "short", "has space in it", "a/b/c/d/e/f", "x".repeat(81), "<script>alert(1)</script>", null, undefined, 5]) assert.ok(!isReference(bad), String(bad));
});

// ---------------------------------------------------------------- polling, with a fake clock: no wall-clock in any assertion
type Script = FetchResult[];
function harness(script: Script, over: { cancelAfter?: number } = {}) {
  let t = 0;
  let calls = 0;
  const updates: FetchResult[] = [];
  const sleeps: number[] = [];
  const order = (status: OrderStatus): FetchResult => ({ kind: "order", order: { reference: "lo-abcdef", status, currency: "NGN", amountMinor: 100, items: [], paidAt: null } });
  const run = () =>
    pollOrder({
      fetchOrder: async () => script[Math.min(calls++, script.length - 1)],
      onUpdate: (r) => updates.push(r),
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
      now: () => t,
      cancelled: () => over.cancelAfter !== undefined && calls >= over.cancelAfter,
    });
  return { run, updates, sleeps, calls: () => calls, order };
}

test("pollOrder: asks every 3 s while pending and stops the moment the order is paid", async () => {
  const h = harness([]);
  const script = [h.order("pending"), h.order("pending"), h.order("paid")];
  const h2 = harness(script);
  assert.equal(await h2.run(), "settled");
  assert.equal(h2.calls(), 3);
  assert.deepEqual(h2.sleeps, [POLL_INTERVAL_MS, POLL_INTERVAL_MS]);
});

test("pollOrder: every final state stops it (failed, expired, mismatch, paid)", async () => {
  for (const s of ["paid", "failed", "expired", "mismatch"] as const) {
    const h = harness([]);
    const h2 = harness([h.order(s)]);
    assert.equal(await h2.run(), "settled", s);
    assert.equal(h2.calls(), 1, s);
  }
});

test("pollOrder: a forever-pending order gives up after 2 minutes, with the number of asks the interval implies", async () => {
  const h = harness([]);
  const h2 = harness([h.order("pending")]);
  assert.equal(await h2.run(), "timeout");
  assert.equal(h2.calls(), POLL_MAX_MS / POLL_INTERVAL_MS + 1, "an ask every 3 s from 0 s to 120 s inclusive, then it stops");
  assert.ok(h2.sleeps.reduce((a, b) => a + b, 0) <= POLL_MAX_MS);
});

test("pollOrder: an unknown order stops at once; a failed call is not final and is retried", async () => {
  assert.equal(await harness([{ kind: "missing" }]).run(), "missing");
  const h = harness([]);
  const h2 = harness([{ kind: "error" }, { kind: "error" }, h.order("paid")]);
  assert.equal(await h2.run(), "settled");
  assert.equal(h2.calls(), 3);
});

test("pollOrder: errors forever also end at the limit", async () => {
  const h = harness([{ kind: "error" }]);
  assert.equal(await h.run(), "timeout");
  assert.equal(h.calls(), POLL_MAX_MS / POLL_INTERVAL_MS + 1);
});

test("pollOrder: stops asking when the page is gone", async () => {
  const h = harness([]);
  const h2 = harness([h.order("pending")], { cancelAfter: 2 });
  assert.equal(await h2.run(), "cancelled");
  assert.equal(h2.calls(), 2);
});
