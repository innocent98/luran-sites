// Run: npx tsx --test src/parts/logic.test.ts   (the pure rules of the parts; the elements themselves: src/parts/parts.browser.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampInt, formatPrice, isOpenNow, parseFields, safeFormName, waLink, cartSummary, oneOf, clip } from "./logic";

test("clampInt: in range, clamped, junk falls back", () => {
  assert.equal(clampInt("5", 1, 48, 12), 5);
  assert.equal(clampInt("999", 1, 48, 12), 48);
  assert.equal(clampInt("0", 1, 48, 12), 1);
  assert.equal(clampInt("-4", 1, 48, 12), 1);
  assert.equal(clampInt("abc", 1, 48, 12), 12);
  assert.equal(clampInt(null, 1, 48, 12), 12);
  assert.equal(clampInt("3.9", 1, 48, 12), 3);
  assert.equal(clampInt("1e9", 1, 48, 12), 12);
});

test("oneOf and clip", () => {
  assert.equal(oneOf("list", ["grid", "list"], "grid"), "list");
  assert.equal(oneOf("LIST", ["grid", "list"], "grid"), "list");
  assert.equal(oneOf("evil", ["grid", "list"], "grid"), "grid");
  assert.equal(oneOf(null, ["grid", "list"], "grid"), "grid");
  assert.equal(clip("  hello  ", 3), "hel");
  assert.equal(clip(null, 5), "");
  assert.equal(clip("😀😀😀", 2), "😀😀", "clips on code points");
});

test("form name: the contract pattern, and secret-like words are refused", () => {
  for (const ok of ["contact", "quote-request", "a1", "x".repeat(40)]) assert.equal(safeFormName(ok), ok);
  for (const bad of [null, "", "Contact", "has space", "a_b", "x".repeat(41), "../x", "a/b", "password", "card-details", "bvn-check", "my-pin", "otp", "ssn", "cvv"]) assert.equal(safeFormName(bad), null, String(bad));
  assert.equal(safeFormName("shipping"), "shipping", "'pin' inside a word is not a secret word");
  assert.equal(safeFormName("pinned-posts"), "pinned-posts");
});

test("fields: the closed list, default, order kept, unknown dropped, secrets refuse the whole form", () => {
  assert.deepEqual(parseFields(null)?.map((f) => f.name), ["name", "phone", "message"]);
  assert.deepEqual(parseFields("name, email ,message")?.map((f) => f.name), ["name", "email", "message"]);
  const f = parseFields("name,select:Commercial|Property|Not sure,date,time,number")!;
  assert.deepEqual(f.map((x) => x.type), ["text", "select", "date", "time", "number"]);
  assert.equal(f[1].name, "choice");
  assert.deepEqual(f[1].choices, ["Commercial", "Property", "Not sure"]);
  assert.deepEqual(parseFields("name,bogus,email")?.map((x) => x.name), ["name", "email"]);
  const a = parseFields("name,address,message")!;
  assert.deepEqual(a.map((x) => [x.name, x.type, x.label]), [["name", "text", "Name"], ["address", "textarea", "Delivery address"], ["message", "textarea", "Message"]]);
  assert.equal(parseFields("address:foo,name")?.map((x) => x.name).join(), "name", "address takes no argument, like every plain token");
  assert.equal(parseFields("shipping-address"), null, "only the token `address` exists: an unknown one draws no form");
  assert.equal(parseFields("name,email,name")?.length, 2, "duplicates dropped");
  for (const bad of ["name,password", "card", "cvv,name", "name,otp", "bvn", "ssn", "pin", "name,select:Visa|Card"]) {
    if (bad === "name,select:Visa|Card") assert.ok(parseFields(bad), "option text is not a field name");
    else assert.equal(parseFields(bad), null, bad);
  }
  assert.equal(parseFields("bogus,worse"), null, "nothing valid left: render nothing, not an empty form");
  assert.equal(parseFields(Array.from({ length: 30 }, () => "name").join(","))?.length, 1);
  assert.equal(parseFields("select:a")?.[0].choices?.length, 1);
  assert.equal(parseFields("select:")?.length ?? 0, 0, "a select without choices is dropped");
  assert.ok(parseFields(`select:${Array.from({ length: 40 }, (_, i) => "o" + i).join("|")}`)![0].choices!.length <= 20);
});

test("formatPrice: currency symbol, whole numbers, bad currency falls back to code and amount", () => {
  assert.match(formatPrice({ amount: 4500, currency: "NGN" }, "en"), /4,500/);
  assert.ok(!formatPrice({ amount: 4500, currency: "NGN" }, "en").includes(".00"));
  assert.equal(formatPrice({ amount: 12, currency: "ZZZZ" }, "en"), "ZZZZ 12");
  assert.equal(formatPrice(null, "en"), "");
  assert.equal(formatPrice({ amount: Number.NaN, currency: "NGN" }, "en"), "");
});

test("waLink: digits only, encoded text, never a foreign host", () => {
  assert.equal(waLink("+234 800 000 0001", "Hi & bye"), "https://wa.me/2348000000001?text=Hi%20%26%20bye");
  assert.equal(waLink("2348000000001", ""), "https://wa.me/2348000000001");
  for (const bad of [null, "", "abc", "123", "1".repeat(16), "javascript:alert(1)"]) assert.equal(waLink(bad, "x"), null, String(bad));
  assert.ok(waLink("2348000000001", "x".repeat(2000))!.length < 1200, "the text is bounded");
});

test("cartSummary: reads luran-cart defensively", () => {
  assert.equal(cartSummary(null), "");
  assert.equal(cartSummary("not json"), "");
  assert.equal(cartSummary(JSON.stringify({ items: "x" })), "");
  assert.equal(cartSummary(JSON.stringify({ items: [{ name: "Shirt", qty: 2 }, { name: "Cap", qty: 1 }] })), "Cart: 2 x Shirt, 1 x Cap");
  assert.equal(cartSummary(JSON.stringify({ items: [{ name: 5, qty: 2 }, { name: "Cap", qty: -3 }, { name: "Hat", qty: 1.5 }] })), "");
  assert.ok(cartSummary(JSON.stringify({ items: Array.from({ length: 50 }, (_, i) => ({ name: "Item " + i, qty: 1 })) })).length <= 400);
});

const week = (rows: Record<string, [string, string] | null>) =>
  ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((d) => ({ day: d as "mon", opens: rows[d]?.[0] ?? null, closes: rows[d]?.[1] ?? null }));

test("isOpenNow: weekday, tenant timezone, closed days, overnight hours", () => {
  const hours = { timezone: "Africa/Lagos", weekly: week({ mon: ["09:00", "18:00"], tue: ["09:00", "18:00"], fri: ["20:00", "02:00"] }), display: [] };
  // 2026-12-21 is a Monday. Lagos is UTC+1.
  assert.equal(isOpenNow(hours, new Date("2026-12-21T08:30:00Z")), true, "09:30 Lagos");
  assert.equal(isOpenNow(hours, new Date("2026-12-21T07:30:00Z")), false, "08:30 Lagos, not yet open");
  assert.equal(isOpenNow(hours, new Date("2026-12-21T17:00:00Z")), false, "18:00 Lagos is closing time");
  assert.equal(isOpenNow(hours, new Date("2026-12-23T10:00:00Z")), false, "Wednesday has no hours");
  assert.equal(isOpenNow(hours, new Date("2026-12-25T21:00:00Z")), true, "Friday 22:00 Lagos, overnight shift");
  assert.equal(isOpenNow(hours, new Date("2026-12-26T00:30:00Z")), true, "Saturday 01:30 Lagos: still Friday's shift");
  assert.equal(isOpenNow(hours, new Date("2026-12-26T02:00:00Z")), false, "Saturday 03:00 Lagos: closed");
  assert.equal(isOpenNow({ ...hours, timezone: "Not/AZone" }, new Date()), null, "an unknown timezone says nothing");
  assert.equal(isOpenNow({ timezone: "Africa/Lagos", weekly: [], display: [] }, new Date()), null);
});
