/**
 * Real responses of the renderer's checkout routes, on the public host and on the secure address, written to
 * docs/evidence/site-checkout-part/http-captures.json. Needs the mock API on :4010 and `next dev -p 3100` against it
 * (docs/sop/site-checkout-part.md, "Operate"). The buyer is a placeholder; the mock API stands in for the Luran API and Paystack is
 * never contacted (a redirect to it is recorded, not followed). Tokens and order references are replaced by placeholders.
 *   npx tsx scripts/checkout-captures.ts
 */
import { writeFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";

const PORT = 3100;
const PUBLIC = "store-fashion.localhost";
const SECURE = "store-fashion--secure.localhost";
const MOCK = "http://127.0.0.1:4010/__mock";
const PATH = "/_luran/checkout";
const BUYER = { name: "Ada Placeholder", phone: "+2348012345678", email: "ada@example.test", address: "12 Placeholder Avenue", note: "Call at the gate" };
const SHOW = ["content-type", "cache-control", "referrer-policy", "retry-after", "x-robots-tag", "allow", "location", "content-security-policy", "cross-origin-opener-policy"];

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; text: string };
const captures: { name: string; host: string; request: string; status: number; headers: Record<string, string>; body: unknown }[] = [];
const ctl = (p: string, b: unknown = {}) => fetch(`${MOCK}/${p}`, { method: "POST", body: JSON.stringify(b) });

/** node:http, so the Host header is ours and no redirect is ever followed. */
const send = (host: string, method: string, url: string, body = "", headers: Record<string, string> = {}) =>
  new Promise<Answer>((resolve, reject) => {
    const req = request({ hostname: "localhost", port: PORT, method, path: url, headers: { host: `${host}:${PORT}`, ...headers, ...(body ? { "content-length": String(Buffer.byteLength(body)) } : {}) } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });

const references = new Map<string, string>();
/** Order references look like secrets to a scanner: each real one becomes a numbered placeholder. */
const scrub = (s: string) =>
  s.replace(/lo-[0-9a-f]{32}/g, (r) => {
    if (/^lo-0+$/.test(r)) return r;
    if (!references.has(r)) references.set(r, `lo-${String(references.size + 1).padStart(32, "0")}`);
    return references.get(r)!;
  });

/** A page is kept as what a buyer reads: its heading, its notices and field errors. */
function readable(a: Answer): unknown {
  const type = String(a.headers["content-type"] ?? "");
  if (type.includes("json")) return JSON.parse(scrub(a.text));
  if (!type.includes("html")) return a.text;
  const texts = (re: RegExp) => [...a.text.matchAll(re)].map((m) => scrub(m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()));
  return { html: true, heading: texts(/<h1[^>]*>([\s\S]*?)<\/h1>/g), notices: texts(/<p class="notice[^"]*"[^>]*>([\s\S]*?)<\/p>/g), fieldErrors: texts(/<small class="error"[^>]*>([\s\S]*?)<\/small>/g), hasForm: a.text.includes(`<form method="post" action="${PATH}">`), hasScript: /<script/i.test(a.text) };
}

async function cap(name: string, host: string, method: string, url: string, body = "", headers: Record<string, string> = {}, shown = body) {
  const a = await send(host, method, url, body, headers);
  captures.push({
    name,
    host,
    request: `${method} ${scrub(url)}${shown ? ` ${shown}` : ""}`,
    status: a.status,
    headers: Object.fromEntries(SHOW.flatMap((h) => (a.headers[h] ? [[h, scrub(String(a.headers[h]))]] : []))),
    body: readable(a),
  });
  return a;
}

/** The checkout page's hidden fields and the cookie that goes with them. */
async function openForm(items: string) {
  const a = await send(SECURE, "GET", `${PATH}?items=${items}`);
  const hidden = Object.fromEntries([...a.text.matchAll(/<input type="hidden" name="([a-z]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2]]));
  return { hidden, cookie: String(a.headers["set-cookie"] ?? "").split(";")[0] };
}

type Change = { buyer?: Partial<typeof BUYER>; hidden?: Record<string, string>; headers?: Record<string, string>; noCookie?: boolean };

/** One press of "Pay now", as a browser sends it under Referrer-Policy: no-referrer (Origin: null). */
async function pay(name: string, items: string, change: Change = {}) {
  const form = await openForm(items);
  const fields = { ...form.hidden, ...change.hidden, ...BUYER, ...change.buyer };
  const headers = { "content-type": "application/x-www-form-urlencoded", origin: "null", "sec-fetch-site": "same-origin", ...(change.noCookie ? {} : { cookie: form.cookie }), ...change.headers };
  const shown = new URLSearchParams({ ...fields, csrf: "PLACEHOLDER-TOKEN", key: "PLACEHOLDER-KEY" }).toString();
  return cap(name, SECURE, "POST", PATH, new URLSearchParams(fields).toString(), headers, shown);
}

async function main() {
  await ctl("reset-orders");
  await ctl("payments", { slug: "store-fashion", mode: "ok" });
  const cart = "off_agbada:2,off_gown:1";

  await cap("01 public: checkout config", PUBLIC, "GET", `${PATH}/config`);
  await cap("02 public: a pinned old page posts an order: 410", PUBLIC, "POST", PATH, JSON.stringify({ items: [{ offering_id: "off_agbada", qty: 1 }], buyer: BUYER }), { "content-type": "application/json" });
  await cap("03 secure: the checkout page", SECURE, "GET", `${PATH}?items=${cart}`);
  await cap("04 secure: empty cart", SECURE, "GET", PATH);
  await cap("05 secure: unavailable item", SECURE, "GET", `${PATH}?items=off_senator:1`);
  await cap("06 secure: unknown item", SECURE, "GET", `${PATH}?items=off_nope:1`);
  const paid = await pay("07 secure: pay: 303 to Paystack", cart);
  const reference = [...(await (await fetch(`${MOCK}/orders`)).json() as { reference: string }[])].at(-1)?.reference;
  if (paid.status !== 303 || !reference) throw new Error(`no order was made (${paid.status})`);
  await pay("08 secure: fields refused", cart, { buyer: { name: "", phone: "12", email: "nope" } });
  await pay("09 secure: the total shown is not the total now", cart, { hidden: { total: "1" } });
  await pay("10 secure: no token cookie", cart, { noCookie: true });
  await pay("11 secure: posted from another site", cart, { headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } });
  await ctl("payments", { slug: "store-fashion", mode: "not_configured" });
  await pay("12 secure: payments not configured", "off_agbada:1");
  await ctl("payments", { slug: "store-fashion", mode: "test_mode" });
  await pay("13 secure: payments in test mode", "off_agbada:1");
  await ctl("payments", { slug: "store-fashion", mode: "ok" });

  for (const status of ["pending", "paid", "failed", "expired", "mismatch"]) {
    await ctl("order", { reference, status });
    await cap(`14 secure return page: ${status}`, SECURE, "GET", `${PATH}/return?reference=${reference}`);
  }
  await cap("15 secure return page: unknown reference", SECURE, "GET", `${PATH}/return?reference=lo-00000000000000000000000000000000`);
  await ctl("order", { reference, status: "paid" });
  await cap("16 public: status, for orders made on a pinned old page", PUBLIC, "GET", `${PATH}/status?reference=${reference}`);
  await cap("17 secure: / goes to the shop", SECURE, "GET", "/");
  await cap("18 secure: a tenant path", SECURE, "GET", "/shop");

  const out = JSON.stringify(captures, null, 2) + "\n";
  writeFileSync(path.join(process.cwd(), "docs", "evidence", "site-checkout-part", "http-captures.json"), out);
  console.log(captures.map((c) => `${c.status} ${c.name}`).join("\n"));
}
void main();
