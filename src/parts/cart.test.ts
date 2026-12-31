// Run: npx tsx --test src/parts/cart.test.ts
// The cart rules in Node: quantities 1..50, 40 lines, one currency, and a stored value the shopper may have edited.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addLine, chatOrderPrompt, checkoutHref, clampQty, cartCount, estimate, MAX_LINES, parseCart, removeLine, serializeCart, setLineQty, emptyCart, type Cart } from "./cart";
import { cartSummary } from "./logic";

const NGN = { amount: 1500, currency: "NGN" };
const line = (n: number, price = NGN) => ({ id: `off-${n}`, name: `Item ${n}`, price });

test("clampQty: whole numbers from 1 to 50, anything else is clamped, never passed on", () => {
  for (const [input, want] of [[1, 1], [50, 50], [0, 1], [-4, 1], [51, 50], [1_000_000_000, 50], [2.9, 2], [NaN, 1], [Infinity, 1], ["7", 7], ["900", 50], ["abc", 1], [null, 1], [undefined, 1], [{}, 1]] as const) {
    assert.equal(clampQty(input), want, String(input));
  }
});

test("addLine: the same offering counts together and stops at 50", () => {
  let c = emptyCart();
  c = addLine(c, line(1)).cart;
  c = addLine(c, line(1)).cart;
  assert.deepEqual(c.items.map((x) => [x.id, x.qty]), [["off-1", 2]]);
  assert.equal(addLine(c, line(1), 1_000).cart.items[0].qty, 50);
  assert.equal(cartCount(c), 2);
});

test("addLine: at most 40 different lines, the 41st is refused and the cart is unchanged", () => {
  let c = emptyCart();
  for (let i = 1; i <= MAX_LINES; i++) c = addLine(c, line(i)).cart;
  assert.equal(c.items.length, 40);
  const r = addLine(c, line(41));
  assert.equal(r.error, "full");
  assert.equal(r.cart, c);
  assert.equal(addLine(c, line(40)).error, undefined, "an offering already in the cart can still be added to");
});

test("addLine: one currency only", () => {
  const c = addLine(emptyCart(), line(1)).cart;
  const r = addLine(c, line(2, { amount: 10, currency: "USD" }));
  assert.equal(r.error, "currency");
  assert.deepEqual(r.cart, c);
});

test("addLine: a line without a firm price, a bad id or an empty name is refused", () => {
  const c = emptyCart();
  assert.equal(addLine(c, { id: "a", name: "A", price: null }).error, "invalid");
  assert.equal(addLine(c, { id: "a b", name: "A", price: NGN }).error, "invalid");
  assert.equal(addLine(c, { id: "a", name: "   ", price: NGN }).error, "invalid");
  assert.equal(addLine(c, { id: "a", name: "A", price: { amount: -1, currency: "NGN" } }).error, "invalid");
  assert.equal(addLine(c, { id: "a", name: "A", price: { amount: 1, currency: "naira" } }).error, "invalid");
});

test("setLineQty clamps; removeLine removes", () => {
  let c = addLine(emptyCart(), line(1)).cart;
  assert.equal(setLineQty(c, "off-1", 0).items[0].qty, 1);
  assert.equal(setLineQty(c, "off-1", 999).items[0].qty, 50);
  assert.equal(setLineQty(c, "off-1", "12").items[0].qty, 12);
  assert.equal(setLineQty(c, "nope", 5).items[0].qty, 1);
  c = removeLine(c, "off-1");
  assert.deepEqual(c.items, []);
});

test("parseCart: a stored value the shopper edited is cleaned, never trusted", () => {
  assert.deepEqual(parseCart(null), emptyCart());
  assert.deepEqual(parseCart(""), emptyCart());
  assert.deepEqual(parseCart("not json"), emptyCart());
  assert.deepEqual(parseCart('{"items":"x"}'), emptyCart());
  const raw = JSON.stringify({
    items: [
      { id: "a", name: "A", qty: 9999, price: NGN },
      { id: "a", name: "A again", qty: 3, price: NGN }, // duplicate id: merged, still capped
      { id: "b", name: "B", qty: 0, price: NGN },
      { id: "c", name: "C", qty: 2, price: { amount: 5, currency: "USD" } }, // other currency: dropped
      { id: "d d", name: "bad id", qty: 1, price: NGN },
      { id: "e", name: "no price", qty: 1 },
      { id: "f", name: "x".repeat(500), qty: 1, price: NGN, evil: "<script>" },
      null,
      "string",
    ],
  });
  const c = parseCart(raw);
  assert.deepEqual(c.items.map((x) => [x.id, x.qty]), [["a", 50], ["b", 1], ["f", 1]]);
  assert.equal(c.items[2].name.length, 120);
  assert.ok(!("evil" in c.items[2]), "unknown fields are dropped");
});

test("parseCart: more than 40 stored lines keep the first 40", () => {
  const items = Array.from({ length: 80 }, (_, i) => ({ id: `o${i}`, name: `N${i}`, qty: 1, price: NGN }));
  assert.equal(parseCart(JSON.stringify({ items })).items.length, 40);
});

test("a cart round-trips, and the WhatsApp summary reads what the cart wrote", () => {
  let c: Cart = emptyCart();
  c = addLine(c, line(1)).cart;
  c = addLine(c, line(1)).cart;
  c = addLine(c, { id: "cap", name: "Cap", price: NGN }).cart;
  assert.deepEqual(parseCart(serializeCart(c)), c);
  assert.equal(cartSummary(serializeCart(c)), "Cart: 2 x Item 1, 1 x Cap");
  assert.equal(chatOrderPrompt(c), "Hi, I'd like to order: 2 x Item 1, 1 x Cap");
  assert.equal(chatOrderPrompt(emptyCart()), "");
  assert.deepEqual(estimate(c), { amount: 4500, currency: "NGN" });
  assert.equal(estimate(emptyCart()), null);
});

test("the chat prompt never passes 300 characters", () => {
  let c: Cart = emptyCart();
  for (let i = 1; i <= 30; i++) c = addLine(c, { id: `o${i}`, name: "A very long product name that goes on", price: NGN }).cart;
  assert.ok(Array.from(chatOrderPrompt(c)).length <= 300);
});

test("checkoutHref: ids and quantities only, in the form the secure checkout reads", () => {
  let c = addLine(emptyCart(), line(1), 2).cart;
  c = addLine(c, { id: "3f2504e0-4f89-41d3-9a0c-0305e82c3301", name: "Secret name", price: NGN }).cart;
  const href = checkoutHref("https://shop--secure.sites.test/_luran/checkout", c);
  assert.equal(href, "https://shop--secure.sites.test/_luran/checkout?items=off-1:2,3f2504e0-4f89-41d3-9a0c-0305e82c3301:1");
  assert.ok(!/Secret|1500|NGN/.test(href));
});
