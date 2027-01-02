// Run: npx tsx --test src/secure/account.test.ts
// The account page of the secure address against the mock Luran API: whose it is, what it shows, and that nothing changes an account
// without this browser's token.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { PUBLIC, SECURE, startShop, UUID_ITEM } from "./test-shop";
import { browser, hidden, signInAs, type Handler } from "./test-visitor";

let shop: Awaited<ReturnType<typeof startShop>>;
let account: { GET: Handler; POST: Handler };
before(async () => {
  shop = await startShop();
  account = await import("@/app/lsb/secure-account/[host]/route");
});
after(() => shop.stop());
beforeEach(async () => {
  await shop.reset();
  await shop.control("sign-in", { slug: "store-fashion", enabled: true });
});

const PAGE = "/_luran/account";
const EMAIL = "adaeze.q@buyer.test";
const SESSION = "__Host-luran_session";
const CLEARED = `${SESSION}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

/** Calls to the account that change something. */
const writes = () => shop.calls.filter((c) => c.method !== "GET" && /\/account(\/sign-out|\/delete)?$/.test(c.url));
const signedIn = async (email = EMAIL) => {
  const at = browser(SECURE);
  assert.equal((await signInAs(shop, at, email)).status, 303);
  shop.calls.length = 0;
  return at;
};
const page = async (at: ReturnType<typeof browser>, path = PAGE) => (await at.get(account.GET, path)).text();
const act = (at: ReturnType<typeof browser>, html: string, action: string, fields: Record<string, string | string[]> = {}, extra: Record<string, string> = {}) =>
  at.post(account.POST, PAGE, { csrf: hidden(html, "csrf"), action, ...fields }, extra);

/** An order in the mock, as a checkout made it. */
async function order(email: string, paid = true, stage?: string) {
  const res = await fetch(`${process.env.LURAN_API_BASE}/public/sites/${SECURE}/checkout`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-renderer-key": "k", "x-luran-client-ip": "198.51.100.9" },
    body: JSON.stringify({ items: [{ offering_id: UUID_ITEM, qty: 2 }], buyer: { name: "Typed At Checkout", phone: "+234 801 555 0199", email, address: "99 Stranger Street" } }),
  });
  const { reference } = (await res.json()) as { reference: string };
  if (paid) await shop.control("order", { reference, status: "paid", stage });
  shop.calls.length = 0;
  return reference;
}

test("signed out, the page goes to sign-in; an ended session is forgotten on the way", async () => {
  const out = await browser(SECURE).get(account.GET, PAGE);
  assert.equal(out.status, 303);
  assert.equal(out.headers.get("location"), "/_luran/sign-in");
  assert.equal(shop.calls.filter((c) => c.url.includes("/account")).length, 0);

  const at = await signedIn();
  await shop.control("revoke-sessions", {});
  const ended = await at.get(account.GET, PAGE);
  assert.equal(ended.status, 303);
  assert.equal(ended.headers.get("location"), "/_luran/sign-in");
  assert.deepEqual(ended.headers.getSetCookie(), [CLEARED]);
  assert.equal(at.jar.has(SESSION), false);
});

test("it shows the paid orders with their stage, totals, reference and date, and nothing typed on an order", async () => {
  const packed = await order(EMAIL, true, "packed");
  const unpaid = await order(EMAIL, false);
  const other = await order("someone.else@buyer.test");
  const at = await signedIn();
  const html = await page(at);
  assert.match(html, new RegExp(`Signed in as <strong>${EMAIL.replace(/\./g, "\\.")}</strong>`));
  assert.match(html, /<h3>Packed<\/h3>/);
  assert.ok(html.includes(`Reference: ${packed}`));
  assert.match(html, /Paid on \d{1,2} \w+ \d{4}/);
  assert.match(html, /Test order/);
  assert.match(html, /Order total<\/td><td>(₦|NGN)\s?5,000/);
  assert.ok(!html.includes(unpaid) && !html.includes(other));
  assert.ok(!/Typed At Checkout|Stranger Street|555 0199/.test(html), "a stranger can type your email at checkout");
  assert.ok(!html.includes(at.jar.get(SESSION)!) && !/<script/i.test(html));
  assert.equal(shop.calls.find((c) => c.url.endsWith("/account"))!.headers["x-luran-session"], at.jar.get(SESSION));
});

test("escapes everything typed", async () => {
  await order(EMAIL); // the item's name is markup
  const at = await signedIn();
  const first = await page(at);
  const nasty = { name: `"><script>alert(1)</script>`, phone: "+234 801 555 0199", address: [`</textarea><script>alert(2)</script>\r\nLagos & "Lekki"`] };
  assert.equal((await act(at, first, "save", nasty)).status, 303);
  const html = await page(at);
  assert.ok(!/<script/i.test(html));
  assert.ok(html.includes(`value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"`));
  assert.ok(html.includes("&lt;/textarea&gt;&lt;script&gt;alert(2)&lt;/script&gt;\nLagos &amp; &quot;Lekki&quot;</textarea>"));
  assert.ok(html.includes("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
});

test("saving sends the name, phone and addresses; an emptied box removes an address", async () => {
  const at = await signedIn();
  const res = await act(at, await page(at), "save", { name: "  Ada ", phone: "+234 801 555 0199", address: ["1 Marina\r\nLagos", "", "  2 Broad Street "] });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/_luran/account?saved=1");
  const put = writes()[0];
  assert.equal(put.method, "PUT");
  assert.deepEqual(JSON.parse(put.body), { name: "Ada", phone: "+234 801 555 0199", addresses: ["1 Marina\nLagos", "2 Broad Street"] });
  const html = await page(at, `${PAGE}?saved=1`);
  assert.match(html, /Saved\./);
  assert.equal(html.match(/<textarea/g)!.length, 3, "the two addresses and an empty box for another");
  assert.ok((await act(at, html, "save", { name: "", phone: "", address: [] })).status === 303);
  assert.deepEqual(JSON.parse(writes()[1].body), { name: "", phone: "", addresses: [] });
});

test("five addresses at most, and a value that is too long or no phone number is said so and not sent", async () => {
  const at = await signedIn();
  const first = await page(at);
  for (const fields of [{ name: "a".repeat(121), phone: "", address: [] }, { name: "", phone: "call me", address: [] }, { name: "", phone: "", address: ["a".repeat(501)] }, { name: "", phone: "", address: ["1", "2", "3", "4", "5", "6"] }]) {
    const res = await act(at, first, "save", fields);
    assert.equal(res.status, 422, JSON.stringify(fields).slice(0, 80));
    const html = await res.text();
    assert.match(html, /class="error"/);
    at.jar.set("__Host-luran_csrf", hidden(first, "csrf"));
  }
  assert.equal(writes().length, 0);
  shop.stub.account = (call) => (call.method === "PUT" ? Response.json({ error: { code: "validation_failed", message: "no", details: { fields: { phone: "invalid" } } } }, { status: 422 }) : null);
  const refused = await act(at, first, "save", { name: "Ada", phone: "+234 801 555 0199", address: [] });
  assert.equal(refused.status, 422);
  const html = await refused.text();
  assert.match(html, /7 to 15 digits/);
  assert.ok(html.includes('value="Ada"'), "what was typed is kept");
});

test("every action needs the token", async () => {
  const at = await signedIn();
  const html = await page(at);
  const csrf = hidden(html, "csrf");
  for (const action of ["save", "signout", "everywhere", "delete"]) {
    for (const [token, headers] of [["", {}], ["z".repeat(43), {}], [csrf, { "sec-fetch-site": "same-site" }], [csrf, { origin: "https://evil.test" }]] as [string, Record<string, string>][]) {
      at.jar.set("__Host-luran_csrf", csrf);
      const res = await at.post(account.POST, PAGE, { csrf: token, action, confirm: "yes", name: "Mallory" }, headers);
      assert.equal(res.status, 403, `${action} ${JSON.stringify(headers)}`);
      await res.text();
    }
  }
  assert.equal(writes().length, 0);
  assert.ok(at.jar.has(SESSION));
  at.jar.set("__Host-luran_csrf", csrf);
  const odd = await at.post(account.POST, PAGE, { csrf, action: "promote" });
  assert.equal(odd.status, 400);
  assert.equal(writes().length, 0);
  // A post made elsewhere does not get to fill our page.
  const forged = await (await at.post(account.POST, PAGE, { action: "save", name: "Mallory Forged" }, { "sec-fetch-site": "cross-site" })).text();
  assert.ok(!forged.includes("Mallory Forged"));
});

test("sign out ends this session and forgets it here", async () => {
  const at = await signedIn();
  const session = at.jar.get(SESSION)!;
  const res = await act(at, await page(at), "signout");
  assert.equal(res.status, 200);
  assert.match(await res.text(), /You are signed out/);
  assert.ok(res.headers.getSetCookie().includes(CLEARED));
  assert.deepEqual(JSON.parse(writes()[0].body), { everywhere: false });
  assert.equal(writes()[0].headers["x-luran-session"], session);
  assert.equal(at.jar.has(SESSION), false);
});

test("sign out everywhere ends the other browsers too, and says so only when it happened", async () => {
  const phone = await signedIn();
  const laptop = await signedIn();
  shop.stub.account = (call) => (call.url.endsWith("/sign-out") ? new Response("boom", { status: 500 }) : null);
  const failed = await act(laptop, await page(laptop), "everywhere");
  assert.equal(failed.status, 502);
  assert.match(await failed.text(), /could not sign you out everywhere/);
  assert.ok(laptop.jar.has(SESSION), "still signed in, so it can be tried again");
  shop.stub.account = null;
  const res = await act(laptop, await page(laptop), "everywhere");
  assert.match(await res.text(), /signed out on every device/);
  assert.equal((await phone.get(account.GET, PAGE)).status, 303);
});

test("delete needs the tick", async () => {
  const reference = await order(EMAIL);
  const at = await signedIn();
  const html = await page(at);
  assert.match(html, /The shop keeps its records of your orders/);
  assert.match(html, /<input type="checkbox" name="confirm" value="yes" required>/);
  for (const fields of [{}, { confirm: "" }, { confirm: "on" }] as Record<string, string>[]) {
    at.jar.set("__Host-luran_csrf", hidden(html, "csrf"));
    const res = await act(at, html, "delete", fields);
    assert.equal(res.status, 422);
    assert.match(await res.text(), /Tick the box/);
  }
  assert.equal(writes().length, 0);
  at.jar.set("__Host-luran_cart", "off_agbada:1");
  at.jar.set("__Host-luran_csrf", hidden(html, "csrf"));
  const res = await act(at, html, "delete", { confirm: "yes" });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Your account is deleted/);
  assert.deepEqual([at.jar.has(SESSION), at.jar.has("__Host-luran_cart")], [false, false]);
  assert.equal(writes()[0].url.endsWith("/account/delete"), true);
  assert.deepEqual(JSON.parse(writes()[0].body), {});
  assert.ok((await shop.orders()).some((o) => o.reference === reference), "orders stay for the shop");
});

test("when the API cannot say, the page says so and keeps the buyer signed in", async () => {
  const at = await signedIn();
  shop.stub.account = () => new Response("boom", { status: 500 });
  const res = await at.get(account.GET, PAGE);
  assert.equal(res.status, 502);
  assert.match(await res.text(), /try again/i);
  assert.ok(at.jar.has(SESSION));
  assert.ok(!shop.logs.join("\n").includes(at.jar.get(SESSION)!));
});

test("an offline shop still shows the account; a shop without sign-in, or a public host, has none", async () => {
  await shop.control("sign-in", { slug: "unpublished-demo", enabled: true });
  const offline = browser("unpublished-demo--secure.sites.test");
  await signInAs(shop, offline, EMAIL);
  const res = await offline.get(account.GET, PAGE);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /No paid orders yet/);

  const at = await signedIn();
  await shop.control("sign-in", { slug: "store-fashion", enabled: false });
  delete (globalThis as { __lsSecureGate?: unknown }).__lsSecureGate;
  shop.calls.length = 0;
  const off = await at.get(account.GET, PAGE);
  assert.equal(off.status, 404);
  assert.match(await off.text(), /Sign-in is not available/);
  assert.equal(shop.calls.filter((c) => c.url.includes("/account")).length, 0);
  assert.equal((await browser(PUBLIC).get(account.GET, PAGE)).status, 404);
});
