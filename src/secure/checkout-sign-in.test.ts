// Run: npx tsx --test src/secure/checkout-sign-in.test.ts
// Checkout on a shop with buyer sign-in, against the mock Luran API: who is asked to sign in, what a signed-in buyer sees and sends,
// what happens when a session ends in the middle, and that a cart survives the trip through the mailbox.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { SECURE, startShop, UUID_ITEM } from "./test-shop";
import { browser, hidden, signInAs, type Handler } from "./test-visitor";

let shop: Awaited<ReturnType<typeof startShop>>;
let checkout: { GET: Handler; POST: Handler };
before(async () => {
  shop = await startShop();
  checkout = await import("@/app/lsb/secure-checkout/[host]/route");
});
after(() => shop.stop());
beforeEach(async () => {
  await shop.reset();
  await setting(false);
});

const setting = (required: boolean, enabled = true) => shop.control("sign-in", { slug: "store-fashion", enabled, required });
const ITEMS = `off_agbada:1,${UUID_ITEM}:2`;
const PAGE = `/_luran/checkout?items=${ITEMS}`;
const EMAIL = "adaeze.q@buyer.test";
const SESSION = "__Host-luran_session";
const CART = "__Host-luran_cart";
const TYPED = { name: "Typed Name", phone: "+234 801 555 0199", email: "guest@buyer.test", address: "7 Typed Road", note: "Ring twice" };

const text = async (r: Response) => r.text();
const open = async (at: ReturnType<typeof browser>) => text(await at.get(checkout.GET, PAGE));
const send = (at: ReturnType<typeof browser>, html: string, fields: Record<string, string> = {}, extra: Record<string, string> = {}) =>
  at.post(checkout.POST, "/_luran/checkout", { items: hidden(html, "items"), total: hidden(html, "total"), currency: hidden(html, "currency"), key: hidden(html, "key"), csrf: hidden(html, "csrf"), ...fields }, extra);
const signedIn = async (details?: { name: string; phone: string; addresses: string[] }) => {
  const at = browser(SECURE);
  await signInAs(shop, at, EMAIL);
  if (details) {
    const res = await fetch(`${process.env.LURAN_API_BASE}/public/sites/${SECURE}/account`, { method: "PUT", headers: { "content-type": "application/json", "x-renderer-key": "k", "x-luran-client-ip": "198.51.100.9", "x-luran-session": at.jar.get(SESSION)! }, body: JSON.stringify(details) });
    assert.equal(res.status, 200);
  }
  shop.calls.length = 0;
  return at;
};
const sentBuyer = () => JSON.parse(shop.creates().at(-1)!.body).buyer as Record<string, string>;
const DETAILS = { name: "Ada Saved", phone: "+234 700 000 0000", addresses: ["1 First Street\nLagos", `2 "Second" <Close>`] };

test("a shop without sign-in is as it was: no link, no cart cookie, and an old session cookie is neither read nor sent", async () => {
  await setting(true, false); // a requirement with sign-in off means nothing
  const at = browser(SECURE);
  at.jar.set(SESSION, "s".repeat(43));
  const res = await at.get(checkout.GET, PAGE);
  assert.equal(res.headers.getSetCookie().length, 1, "the form's token only");
  const html = await text(res);
  assert.ok(html.includes('name="name"') && !html.includes("/_luran/sign-in") && !html.includes("/_luran/account"));
  assert.equal((await send(at, html, TYPED)).status, 303);
  assert.equal(shop.creates()[0].headers["x-luran-session"], undefined);
  assert.equal(shop.calls.filter((c) => c.url.includes("/account")).length, 0);
});

test("optional sign-in shows a link, and remembers the cart", async () => {
  const at = browser(SECURE);
  const res = await at.get(checkout.GET, PAGE);
  assert.ok(res.headers.getSetCookie().includes(`${CART}=off_agbada:1.${UUID_ITEM}:2; Path=/; Max-Age=1800; HttpOnly; Secure; SameSite=Lax`), res.headers.getSetCookie().join("\n"));
  const html = await text(res);
  assert.match(html, /<a href="\/_luran\/sign-in">Sign in<\/a>/);
  assert.match(html, /<input [^>]*name="email"[^>]*required/);
  assert.ok(!html.includes("readonly"));
});

test("required shows sign-in, not the form", async () => {
  await setting(true);
  const at = browser(SECURE);
  const res = await at.get(checkout.GET, PAGE);
  assert.equal(res.status, 200);
  assert.ok(at.jar.has(CART));
  const html = await text(res);
  assert.match(html, /Sign in to check out/);
  assert.match(html, /<form method="post" action="\/_luran\/sign-in">/);
  assert.ok(!html.includes('action="/_luran/checkout"') && !html.includes('name="name"') && !html.includes("Pay now"));
  assert.equal(hidden(html, "csrf"), at.jar.get("__Host-luran_csrf"));
  assert.equal(shop.quotes().length, 0);

  // A post of an old or crafted checkout form is refused here too, and starts nothing.
  const posted = await at.post(checkout.POST, "/_luran/checkout", { items: ITEMS, total: "1", currency: "NGN", csrf: hidden(html, "csrf"), ...TYPED });
  assert.equal(posted.status, 401);
  assert.match(await text(posted), /Sign in to check out/);
  assert.equal(shop.creates().length, 0);
});

test("signed in: the email is shown and fixed, the details are filled in, and a saved address is a choice", async () => {
  const at = await signedIn(DETAILS);
  const html = await open(at);
  assert.match(html, /<input [^>]*name="email"[^>]*readonly[^>]*value="adaeze\.q@buyer\.test"/);
  assert.ok(html.includes('value="Ada Saved"') && html.includes('value="+234 700 000 0000"'));
  assert.match(html, /<input type="radio" name="saved" value="1 First Street\nLagos" checked>/);
  assert.ok(html.includes('name="saved" value="2 &quot;Second&quot; &lt;Close&gt;"') && !html.includes("<Close>"));
  assert.match(html, /name="saved" value=""/);
  assert.match(html, /<textarea id="f-address" name="address"[^>]*>\n<\/textarea>/);
  assert.ok(!html.includes(at.jar.get(SESSION)!));

  const res = await send(at, html, { name: "Ada Saved", phone: "+234 700 000 0000", email: EMAIL, address: "", saved: "1 First Street\r\nLagos", note: "" });
  assert.equal(res.status, 303);
  assert.match(res.headers.get("location")!, /^https:\/\/checkout\.paystack\.com\//);
  assert.equal(shop.creates()[0].headers["x-luran-session"], at.jar.get(SESSION));
  assert.equal(sentBuyer().address, "1 First Street\nLagos");
  assert.equal(at.jar.has(CART), false, "the cart is paid for: signing in later must not bring it back");
});

test("an address typed in the box is used instead of the one ticked", async () => {
  const at = await signedIn(DETAILS);
  const html = await open(at);
  await send(at, html, { name: "Ada", phone: "+234 700 000 0000", email: EMAIL, address: " 9 New Road ", saved: DETAILS.addresses[0] });
  assert.equal(sentBuyer().address, "9 New Road");
});

test("Update total keeps the ticked address and the typed one, whichever there is", async () => {
  const at = await signedIn(DETAILS);
  const html = await open(at);
  const again = await text(await send(at, html, { action: "update", name: "", phone: "", email: EMAIL, address: "", saved: DETAILS.addresses[1] }));
  assert.match(again, /name="saved" value="2 &quot;Second&quot; &lt;Close&gt;" checked>/);
  assert.ok(again.includes('id="f-name" name="name"') && !again.includes('value="Ada Saved"'), "a field the buyer emptied stays empty");
  const typed = await text(await send(at, again, { action: "update", name: "", phone: "", email: EMAIL, address: "9 New Road", saved: "" }));
  assert.match(typed, /name="saved" value="" checked>/);
  assert.ok(typed.includes("\n9 New Road</textarea>"));
});

test("401 redraws signed out: what was typed is kept and nothing is ordered", async () => {
  const at = await signedIn(DETAILS);
  const html = await open(at);
  await shop.control("revoke-sessions", {});
  shop.calls.length = 0;
  // The account call before the redraw would also say 401; here the checkout call is the one that finds out.
  const res = await send(at, html, { ...TYPED, email: EMAIL });
  assert.equal(res.status, 401);
  assert.equal(at.jar.has(SESSION), false);
  const again = await text(res);
  assert.match(again, /sign-in has ended/);
  assert.ok(again.includes('value="Typed Name"') && again.includes("7 Typed Road</textarea>") && again.includes("Ring twice</textarea>"));
  assert.ok(!again.includes("readonly") && !again.includes('name="saved"') && !again.includes("1 First Street"));
  assert.equal((await shop.orders()).length, 0);
  // Pressing Pay again now orders as a guest, with no session.
  assert.equal((await send(at, again, { ...TYPED, email: EMAIL })).status, 303);
  assert.equal(shop.creates().at(-1)!.headers["x-luran-session"], undefined);
});

test("401 on a shop that requires sign-in redraws the sign-in form", async () => {
  await setting(true);
  const at = await signedIn();
  const html = await open(at);
  await shop.control("revoke-sessions", {});
  const res = await send(at, html, { ...TYPED, email: EMAIL });
  assert.equal(res.status, 401);
  assert.equal(at.jar.has(SESSION), false);
  assert.ok(at.jar.has(CART));
  const again = await text(res);
  assert.match(again, /sign-in has ended/);
  assert.match(again, /action="\/_luran\/sign-in"/);
  assert.equal((await shop.orders()).length, 0);
});

test("the API's own sign_in_required is obeyed even when this renderer still thinks sign-in is optional", async () => {
  const at = browser(SECURE);
  const html = await open(at);
  await setting(true); // the renderer keeps the old answer for a moment
  const res = await send(at, html, TYPED);
  assert.equal(res.status, 401);
  assert.match(await text(res), /action="\/_luran\/sign-in"/);
  assert.equal((await shop.orders()).length, 0);
});

test("a session that ended before the page was opened is forgotten", async () => {
  const at = await signedIn(DETAILS);
  await shop.control("revoke-sessions", {});
  const html = await open(at);
  assert.equal(at.jar.has(SESSION), false);
  assert.match(html, /sign-in has ended/);
  assert.ok(!html.includes("readonly") && !html.includes("Ada Saved"));
});

test("when the account cannot be looked up, a signed-in buyer is not silently treated as a guest", async () => {
  const at = await signedIn();
  shop.stub.account = () => new Response("boom", { status: 500 });
  const res = await at.get(checkout.GET, PAGE);
  assert.equal(res.status, 503);
  const html = await text(res);
  assert.match(html, /try again/i);
  assert.ok(!html.includes("Pay now") && at.jar.has(SESSION));
});

test("cart survives sign-in", async () => {
  await setting(true);
  const at = browser(SECURE);
  await open(at); // remembers the cart
  const res = await signInAs(shop, at, EMAIL);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), PAGE);
  const html = await open(at);
  assert.equal(hidden(html, "items"), ITEMS);
  assert.match(html, /Pay now/);
});
