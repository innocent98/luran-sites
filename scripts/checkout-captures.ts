/**
 * Real responses of the renderer's checkout routes, written to docs/evidence/site-checkout-part/http-captures.json: what the browser
 * (or any client of /_luran/checkout) actually receives. Needs the mock API on :4010 and `next dev -p 3100` against it.
 * The buyer is a placeholder; the mock API stands in for the Luran API and Paystack is never involved.
 *   npx tsx scripts/checkout-captures.ts
 */
import { writeFileSync } from "node:fs";
import path from "node:path";

const HOST = "store-fashion.localhost:3100";
const MOCK = "http://127.0.0.1:4010/__mock";
const BUYER = { name: "Ada Placeholder", phone: "+2348012345678", email: "ada@example.test", address: "12 Placeholder Avenue", note: "Call at the gate" };
const SHOW = ["content-type", "cache-control", "referrer-policy", "retry-after", "x-robots-tag", "allow", "content-security-policy"];
const captures: { name: string; request: string; status: number; headers: Record<string, string>; body: unknown }[] = [];
const ctl = (p: string, b: unknown = {}) => fetch(`${MOCK}/${p}`, { method: "POST", body: JSON.stringify(b) });

async function cap(name: string, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`http://${HOST}${url}`, { method, headers: { "content-type": "application/json", origin: `http://${HOST}`, "sec-fetch-site": "same-origin", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text.length > 400 ? `${text.slice(0, 400)}... (${text.length} bytes of HTML)` : text;
  }
  captures.push({ name, request: `${method} ${url}${body !== undefined ? ` ${typeof body === "string" ? body : JSON.stringify(body)}` : ""}`, status: res.status, headers: Object.fromEntries(SHOW.flatMap((h) => (res.headers.get(h) ? [[h, res.headers.get(h)!]] : []))), body: parsed });
  return parsed as Record<string, unknown>;
}

async function main() {
  await ctl("reset-orders");
  await ctl("payments", { slug: "store-fashion", mode: "ok" });
  const ok = await cap("01 create: 201", "POST", "/_luran/checkout", { items: [{ offering_id: "off_agbada", qty: 2 }, { offering_id: "off_gown", qty: 1 }], buyer: BUYER });
  const ref = String(ok.reference);
  await cap("02 status: pending", "GET", `/_luran/checkout/status?reference=${ref}`);
  await ctl("order", { reference: ref, status: "paid" });
  await cap("03 status: paid", "GET", `/_luran/checkout/status?reference=${ref}`);
  for (const s of ["failed", "expired", "mismatch"]) {
    await ctl("order", { reference: ref, status: s });
    await cap(`04 status: ${s}`, "GET", `/_luran/checkout/status?reference=${ref}`);
  }
  await cap("05 status: unknown reference", "GET", "/_luran/checkout/status?reference=lo-00000000000000000000000000000000");
  await cap("06 status: malformed reference", "GET", "/_luran/checkout/status?reference=%3Cscript%3E");
  await cap("07 create: validation_failed", "POST", "/_luran/checkout", { items: [{ offering_id: "off_agbada", qty: 1 }], buyer: { name: "", phone: "12", email: "nope" } });
  await cap("08 create: invalid_quantity", "POST", "/_luran/checkout", { items: [{ offering_id: "off_agbada", qty: 0 }], buyer: BUYER });
  await cap("09 create: unknown_offering", "POST", "/_luran/checkout", { items: [{ offering_id: "off_nope", qty: 1 }], buyer: BUYER });
  await cap("10 create: offering_unavailable", "POST", "/_luran/checkout", { items: [{ offering_id: "off_senator", qty: 1 }], buyer: BUYER });
  await cap("11 create: empty_cart", "POST", "/_luran/checkout", { items: [], buyer: BUYER });
  await cap("12 create: body that is not a cart", "POST", "/_luran/checkout", { items: "x" });
  await cap("13 create: cross-site", "POST", "/_luran/checkout", { items: [{ offering_id: "off_agbada", qty: 1 }], buyer: BUYER }, { "sec-fetch-site": "cross-site", origin: "https://evil.example" });
  await cap("14 create: not JSON", "POST", "/_luran/checkout", "x", { "content-type": "text/plain" });
  await cap("15 create: wrong method", "GET", "/_luran/checkout");
  await ctl("payments", { slug: "store-fashion", mode: "not_configured" });
  await cap("16 create: payments_not_configured", "POST", "/_luran/checkout", { items: [{ offering_id: "off_agbada", qty: 1 }], buyer: BUYER });
  await ctl("payments", { slug: "store-fashion", mode: "test_mode" });
  await cap("17 create: payments_test_mode", "POST", "/_luran/checkout", { items: [{ offering_id: "off_agbada", qty: 1 }], buyer: BUYER });
  await ctl("payments", { slug: "store-fashion", mode: "ok" });
  await cap("18 return page (HTML, headers only matter)", "GET", `/_luran/checkout/return?reference=${ref}`);
  // One visitor may start 10 checkouts a minute on the renderer (and 6 on the API): the calls above used them, so this one is refused with a Retry-After.
  await cap("19 create: 429 rate_limited (one visitor, one minute)", "POST", "/_luran/checkout", { items: [{ offering_id: "off_agbada", qty: 1 }], buyer: BUYER });
  writeFileSync(path.join(process.cwd(), "docs", "evidence", "site-checkout-part", "http-captures.json"), JSON.stringify(captures, null, 2) + "\n");
  console.log(`${captures.length} captures`);
}
void main();
