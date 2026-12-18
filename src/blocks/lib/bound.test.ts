import { test } from "node:test";
import assert from "node:assert/strict";
import { SiteSpec } from "../../spec";
import { EMPTY_BOUND, hoursRows, liveItem, liveReviews, openStatus, withBoundContact } from "./bound";
import type { Bound } from "@/api/schema";
import fs from "node:fs";

const spec = SiteSpec.parse(JSON.parse(fs.readFileSync("fixtures/sites/_minimal.json", "utf8")));
const b = (over: Partial<Bound>): Bound => ({ ...EMPTY_BOUND, ...over });
const off = (o: Partial<Bound["offerings"][number]> = {}) => ({ id: "o1", name: "Live name", description: null, price: { amount: 100, currency: "NGN" }, imageUrl: null, category: null, available: true, updatedAt: "2026-12-18T00:00:00Z", ...o });

test("liveItem: bound values win, spec is the fallback, unavailable is flagged not dropped", () => {
  const item = { id: "i", name: "Spec name", description: "Spec desc", price: { amount: 5, currency: "NGN" }, offeringId: "o1" };
  const a = liveItem(item, b({ offerings: [off()] }));
  assert.deepEqual([a.name, a.price?.amount, a.description, a.available], ["Live name", 100, "Spec desc", true]);
  assert.equal(liveItem(item, b({ offerings: [off({ available: false })] })).available, false);
  assert.equal(liveItem(item, EMPTY_BOUND).name, "Spec name");
  assert.equal(liveItem({ ...item, offeringId: "missing" }, b({ offerings: [off()] })).name, "Spec name");
});

test("liveItem: an unsafe bound image URL is ignored", () => {
  const item = { id: "i", name: "n", offeringId: "o1", image: { src: "/assets/a.svg", alt: "a" } };
  assert.equal(liveItem(item, b({ offerings: [off({ imageUrl: "javascript:alert(1)" })] })).image?.src, "/assets/a.svg");
  assert.equal(liveItem(item, b({ offerings: [off({ imageUrl: "https://res.cloudinary.com/d/image/upload/a.jpg" })] })).image?.src, "https://res.cloudinary.com/d/image/upload/a.jpg");
});

test("withBoundContact: valid bound values win; invalid ones are ignored", () => {
  const good = withBoundContact(spec, b({ contact: { ...EMPTY_BOUND.contact, whatsapp: "2348100000009", email: "new@x.co", address: "New address", social: [{ network: "instagram", url: "https://instagram.com/new" }] } }));
  assert.equal(good.contact.whatsapp, "2348100000009");
  assert.equal(good.contact.email, "new@x.co");
  assert.equal(good.contact.social[0].url, "https://instagram.com/new");
  const bad = withBoundContact(spec, b({ contact: { ...EMPTY_BOUND.contact, whatsapp: "+234 not digits", email: "nope", social: [{ network: "instagram", url: "javascript:alert(1)" }, { network: "myspace", url: "https://myspace.com/a" }] } }));
  assert.equal(bad.contact.whatsapp, spec.contact.whatsapp);
  assert.equal(bad.contact.email, spec.contact.email);
  assert.deepEqual(bad.contact.social, spec.contact.social);
  assert.equal(withBoundContact(spec, EMPTY_BOUND).contact.phone, spec.contact.phone);
});

test("hoursRows: display wins; weekly is grouped when display is empty", () => {
  const weekly = [..."mon tue wed thu fri".split(" ")].map((day) => ({ day: day as "mon", opens: "09:00", closes: "18:00" }));
  weekly.push({ day: "sat" as "mon", opens: "10:00", closes: "14:00" }, { day: "sun" as "mon", opens: null as unknown as string, closes: null as unknown as string });
  const rows = hoursRows({ timezone: "Africa/Lagos", weekly, display: [] });
  assert.deepEqual(rows, [{ days: "Mon to Fri", hours: "9am to 6pm" }, { days: "Sat", hours: "10am to 2pm" }, { days: "Sun", hours: "Closed" }]);
  assert.deepEqual(hoursRows({ timezone: "x", weekly, display: [{ days: "Custom", hours: "Always" }] }), [{ days: "Custom", hours: "Always" }]);
});

const week = (["mon", "tue", "wed", "thu", "fri"] as const).map((day) => ({ day, opens: "09:00" as string | null, closes: "18:00" as string | null })).concat([
  { day: "sat" as "mon", opens: null, closes: null },
  { day: "sun" as "mon", opens: null, closes: null },
]);
const hours = { timezone: "Africa/Lagos", weekly: week, display: [] };

test("openStatus is evaluated in the business timezone (Lagos is UTC+1)", () => {
  // Wed 2026-12-16 08:30 UTC = 09:30 Lagos
  assert.deepEqual(openStatus(hours, new Date("2026-12-16T08:30:00Z")), { open: true, text: "Open now, closes 6pm" });
  // 17:30 UTC = 18:30 Lagos: closed, next opening tomorrow
  assert.deepEqual(openStatus(hours, new Date("2026-12-16T17:30:00Z")), { open: false, text: "Closed, opens tomorrow 9am" });
  // Fri evening: next opening Monday
  assert.equal(openStatus(hours, new Date("2026-12-18T18:00:00Z"))?.text, "Closed, opens Mon 9am");
  // 07:30 UTC = 08:30 Lagos, same day before opening
  assert.equal(openStatus(hours, new Date("2026-12-16T07:30:00Z"))?.text, "Closed, opens 9am");
  assert.equal(openStatus({ ...hours, weekly: [] }, new Date()), null);
  assert.equal(openStatus({ ...hours, timezone: "Not/AZone" }, new Date()), null);
});

test("liveReviews: opt-in, newest first, capped", () => {
  const items = ["2026-01-01", "2026-03-01", "2026-02-01"].map((d, i) => ({ id: `r${i}`, author: "A", text: "t", rating: 5, date: `${d}T00:00:00Z`, source: "luran" }));
  const bound = b({ reviews: { summary: { count: 3, average: 5 }, items } });
  assert.deepEqual(liveReviews(bound, undefined), []);
  assert.deepEqual(liveReviews(bound, true).map((r) => r.date.slice(0, 7)), ["2026-03", "2026-02", "2026-01"]);
  assert.equal(liveReviews(bound, true, 2).length, 2);
});
