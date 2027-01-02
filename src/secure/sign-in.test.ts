// Run: npx tsx --test src/secure/sign-in.test.ts
// Signing in by emailed link on the secure address, against the mock Luran API: what is asked of the API and when, what a forged or
// stale form gets, and that no token, session or address ever reaches a log or a URL the API records.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { secureHeaders } from "./headers";
import { PUBLIC, SECURE, startShop } from "./test-shop";
import { browser, hidden, IP, type Handler } from "./test-visitor";

let shop: Awaited<ReturnType<typeof startShop>>;
let signIn: { GET: Handler; POST: Handler };
let confirm: { GET: Handler; POST: Handler };
before(async () => {
  shop = await startShop();
  signIn = await import("@/app/lsb/secure-sign-in/[host]/route");
  confirm = await import("@/app/lsb/secure-confirm/[host]/route");
});
after(() => shop.stop());
beforeEach(async () => {
  await shop.reset();
  await shop.control("sign-in", { slug: "store-fashion", enabled: true, required: false });
});

const PAGE = "/_luran/sign-in";
const CONFIRM = "/_luran/sign-in/confirm";
const EMAIL = "Adaeze.Q@buyer.test";
const LOWERED = "adaeze.q@buyer.test";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const mail = () => shop.control("mail") as Promise<{ slug: string; email: string; token: string }[]>;
/** The calls of one account endpoint: `link`, `link/peek`, `link/consume`, or "" for the account itself. */
const asked = (path: string) => shop.calls.filter((c) => c.url.endsWith(`/public/sites/${SECURE}/account${path ? `/${path}` : ""}`));
const text = (r: Response) => r.text();

/** Ask for a link as a buyer would, and read it out of the "mailbox". */
async function request(at: ReturnType<typeof browser>, email = EMAIL) {
  const form = await text(await at.get(signIn.GET, PAGE));
  await at.post(signIn.POST, PAGE, { email, csrf: hidden(form, "csrf") });
  return (await mail()).at(-1)!.token;
}
/** Open an emailed link and draw the confirm page. */
async function openLink(at: ReturnType<typeof browser>, token: string) {
  const swap = await at.get(confirm.GET, `${CONFIRM}?t=${token}`);
  assert.equal(swap.status, 303);
  return text(await at.get(confirm.GET, CONFIRM));
}
const press = (at: ReturnType<typeof browser>, page: string, extra: Record<string, string> = {}) => at.post(confirm.POST, CONFIRM, { csrf: hidden(page, "csrf"), link: hidden(page, "link") }, extra);

test("the sign-in page is one email field and a token, under the secure headers", async () => {
  const at = browser(SECURE);
  const res = await at.get(signIn.GET, PAGE);
  assert.equal(res.status, 200);
  for (const [k, v] of Object.entries(secureHeaders())) assert.equal(res.headers.get(k), v, k);
  const html = await text(res);
  assert.match(html, /<form method="post" action="\/_luran\/sign-in">/);
  assert.match(html, /<input [^>]*name="email"[^>]*type="email"/);
  assert.ok(!/<input [^>]*type="password"/.test(html) && !/<script/i.test(html));
  assert.equal(hidden(html, "csrf"), at.jar.get("__Host-luran_csrf"));
  assert.equal(shop.calls.filter((c) => c.url.includes("/account")).length, 0);
});

test("asking for a link sends the typed address in a body and shows the same fixed page for anyone", async () => {
  const first = browser(SECURE);
  const ask = async (email: string) => {
    const form = await text(await first.get(signIn.GET, PAGE));
    const res = await first.post(signIn.POST, PAGE, { email: `  ${email}  `, csrf: hidden(form, "csrf") });
    assert.equal(res.status, 200);
    return (await text(res)).replace(/secure\.[0-9a-f]{12}\.css/g, "x.css");
  };
  const page = await ask(EMAIL);
  assert.match(page, /Check your email/);
  assert.match(page, /open the link on this device/i);
  assert.ok(!page.includes("buyer.test"), "one fixed page: no address in it");
  assert.equal(await ask("somebody.else@buyer.test"), page);
  const [call] = asked("link");
  assert.equal(call.method, "POST");
  assert.deepEqual(JSON.parse(call.body), { email: EMAIL }, "as typed, trimmed: the API does the lowering");
  assert.equal(call.headers["x-luran-client-ip"], IP);
  assert.equal(call.headers["x-renderer-key"], "k");
  assert.ok(!shop.calls.some((c) => /buyer\.test|buyer%40/i.test(c.url)), "no address in a URL the API records");
  assert.ok(!shop.logs.join("\n").includes("buyer.test"), "no address in a log");
});

test("a request without this page's token, from elsewhere, or not a form, sends nothing", async () => {
  const at = browser(SECURE);
  const form = await text(await at.get(signIn.GET, PAGE));
  const csrf = hidden(form, "csrf");
  for (const [fields, headers, status] of [
    [{ email: EMAIL }, {}, 403],
    [{ email: EMAIL, csrf: "x".repeat(43) }, {}, 403],
    [{ email: EMAIL, csrf }, { "sec-fetch-site": "same-site" }, 403],
    [{ email: EMAIL, csrf }, { origin: "https://evil.test" }, 403],
    [{ email: EMAIL, csrf }, { "content-type": "text/plain" }, 415],
    [{ email: EMAIL, csrf, pad: "a".repeat(17_000) }, {}, 413],
  ] as [Record<string, string>, Record<string, string>, number][]) {
    const res = await at.post(signIn.POST, PAGE, fields, headers);
    assert.equal(res.status, status, JSON.stringify(headers));
    await text(res);
  }
  assert.equal(asked("link").length, 0);
  // A form made elsewhere does not get to fill our page.
  const forged = await text(await at.post(signIn.POST, PAGE, { email: "attacker@evil.test" }, { "sec-fetch-site": "cross-site", origin: "null" }));
  assert.ok(!forged.includes("attacker@evil.test"));
});

test("an address that is not one is said so, kept in the field, and not sent", async () => {
  const at = browser(SECURE);
  for (const email of ["", "not-an-address", `${"a".repeat(250)}@b.test`, `<x>@y.test`]) {
    const form = await text(await at.get(signIn.GET, PAGE));
    const res = await at.post(signIn.POST, PAGE, { email, csrf: hidden(form, "csrf") });
    assert.equal(res.status, 422, email);
    const html = await text(res);
    assert.match(html, /aria-invalid="true"/);
    assert.ok(!html.includes("<x>"));
  }
  assert.equal(asked("link").length, 0);
});

test("what the API answers to a request for a link is said in plain words", async () => {
  const cases: [Response | "throw", number, RegExp][] = [
    [Response.json({ error: { code: "rate_limited", message: "no" } }, { status: 429, headers: { "retry-after": "60" } }), 429, /Too many attempts/],
    [Response.json({ error: { code: "validation_failed", message: "no" } }, { status: 422 }), 422, /valid email address/],
    [Response.json({ error: { code: "sign_in_unavailable", message: "no" } }, { status: 404 }), 404, /Sign-in is not available/],
    [new Response("<html>stack trace secret</html>", { status: 500 }), 502, /try again/i],
    ["throw", 503, /try again/i],
  ];
  for (const [answer, status, words] of cases) {
    const at = browser(SECURE);
    const form = await text(await at.get(signIn.GET, PAGE));
    shop.stub.account = () => {
      if (answer === "throw") throw new Error("down");
      return answer.clone();
    };
    const res = await at.post(signIn.POST, PAGE, { email: EMAIL, csrf: hidden(form, "csrf") });
    const html = await text(res);
    assert.equal(res.status, status);
    assert.match(html, words);
    assert.ok(!html.includes("stack trace") && !/Check your email/.test(html));
    shop.stub.account = null;
  }
});

test("a visitor is held back by the renderer too", async () => {
  const at = browser(SECURE);
  let last = 200;
  for (let i = 0; i < 12; i++) {
    const form = await text(await at.get(signIn.GET, PAGE));
    last = (await at.post(signIn.POST, PAGE, { email: EMAIL, csrf: hidden(form, "csrf") })).status;
  }
  assert.equal(last, 429);
  assert.equal(asked("link").length, 10);
});

test("GET consumes nothing: the emailed link becomes a cookie and a clean address, and the page only looks", async () => {
  const at = browser(SECURE);
  const token = await request(at);
  shop.calls.length = 0;
  const swap = await at.get(confirm.GET, `${CONFIRM}?t=${token}&utm=x`);
  assert.equal(swap.status, 303);
  assert.equal(swap.headers.get("location"), CONFIRM);
  assert.equal(swap.headers.get("set-cookie"), `__Host-luran_link=${token}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
  assert.equal(swap.headers.get("referrer-policy"), "no-referrer");
  assert.equal(swap.headers.get("cache-control"), "no-store");
  assert.equal(shop.calls.length, 0, "a mail scanner uses nothing up: no API call at all");

  for (let i = 0; i < 2; i++) await text(await at.get(confirm.GET, CONFIRM));
  assert.equal(asked("link/peek").length, 2);
  assert.deepEqual(JSON.parse(asked("link/peek")[0].body), { token });
  assert.equal(asked("link/consume").length, 0);
});

test("a malformed link is a 404 that sets no cookie and asks nothing", async () => {
  const at = browser(SECURE);
  const good = await request(at);
  shop.calls.length = 0;
  for (const query of ["t=", "t=short", `t=${"a".repeat(42)}!`, `t=${good}&t=${good}`, `t=${"a".repeat(44)}`]) {
    const res = await at.get(confirm.GET, `${CONFIRM}?${query}`);
    assert.equal(res.status, 404, query);
    assert.deepEqual(res.headers.getSetCookie(), []);
    assert.match(await text(res), /no longer valid/);
  }
  assert.equal(shop.calls.length, 0);
});

test("the confirm page names the email, and binds its form to the link it named", async () => {
  const at = browser(SECURE);
  const token = await request(at);
  const page = await openLink(at, token);
  assert.match(page, new RegExp(`Sign in as ${LOWERED.replace(/\./g, "\\.")}\\?`));
  assert.match(page, /Not your address\? Close this page/);
  assert.match(page, /<form method="post" action="\/_luran\/sign-in\/confirm">/);
  assert.equal(hidden(page, "link"), sha(token));
  assert.equal(hidden(page, "csrf"), at.jar.get("__Host-luran_csrf"));
  assert.ok(!page.includes(token), "the token is not written into the page");
});

test("someone already signed in is told who as", async () => {
  const at = browser(SECURE);
  await press(at, await openLink(at, await request(at, "first@buyer.test")));
  const page = await openLink(at, await request(at, "second@buyer.test"));
  assert.match(page, /Sign in as second@buyer\.test\?/);
  assert.match(page, /signed in as <strong>first@buyer\.test<\/strong>/);
});

test("without the cookie the page explains itself and offers no button", async () => {
  const res = await browser(SECURE).get(confirm.GET, CONFIRM);
  assert.equal(res.status, 200);
  const html = await text(res);
  assert.match(html, /Open the link in your email/);
  assert.match(html, /allow cookies/);
  assert.ok(!html.includes("<form"));
  assert.equal(shop.calls.filter((c) => c.url.includes("/account")).length, 0);
});

test("pressing Sign in consumes the link once and starts a session in a __Host- cookie", async () => {
  const at = browser(SECURE);
  const token = await request(at);
  const page = await openLink(at, token);
  const res = await press(at, page);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/_luran/account");
  const session = at.jar.get("__Host-luran_session")!;
  assert.match(session, /^[A-Za-z0-9_-]{43}$/);
  const cookies = res.headers.getSetCookie();
  assert.ok(cookies.includes(`__Host-luran_session=${session}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax`), cookies.join("\n"));
  assert.ok(cookies.includes("__Host-luran_link=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"), cookies.join("\n"));
  assert.deepEqual(JSON.parse(asked("link/consume")[0].body), { token });

  // The same confirm page again, with the link cookie put back: the API says no, and no session is set.
  at.jar.delete("__Host-luran_session");
  const again = await openLink(at, token);
  assert.match(again, /no longer valid/);
  assert.equal(at.jar.get("__Host-luran_session"), undefined);
  assert.equal(at.jar.get("__Host-luran_link"), undefined, "a dead link is not kept");
});

test("a confirm post without this browser's token is refused", async () => {
  const at = browser(SECURE);
  const token = await request(at);
  const page = await openLink(at, token);
  const link = hidden(page, "link");
  const csrf = hidden(page, "csrf");
  for (const [fields, headers, status] of [
    [{ link }, {}, 403],
    [{ link, csrf: "y".repeat(43) }, {}, 403],
    [{ link, csrf }, { "sec-fetch-site": "cross-site" }, 403],
    [{ link, csrf }, { origin: "https://evil.test" }, 403],
    [{ link, csrf }, { cookie: `__Host-luran_link=${token}` }, 403],
  ] as [Record<string, string>, Record<string, string>, number][]) {
    const res = await at.post(confirm.POST, CONFIRM, fields, headers);
    assert.equal(res.status, status, JSON.stringify(headers));
    await text(res);
    at.jar.set("__Host-luran_csrf", csrf); // the redraw gave a new token; the next try posts the old page again
  }
  // Nor does a post from a browser that never opened the link.
  const stranger = browser(SECURE);
  const theirs = await text(await stranger.get(signIn.GET, PAGE));
  const res = await stranger.post(confirm.POST, CONFIRM, { link, csrf: hidden(theirs, "csrf") });
  assert.equal(res.status, 200);
  assert.match(await text(res), /Open the link in your email/);
  assert.equal(asked("link/consume").length, 0);
});

test("a link opened later cannot be confirmed from an older page", async () => {
  const at = browser(SECURE);
  const mine = await request(at, "mine@buyer.test");
  const page = await openLink(at, mine);
  const theirs = await request(browser(SECURE), "attacker@evil.test");
  await at.get(confirm.GET, `${CONFIRM}?t=${theirs}`); // the link cookie now holds another link
  const res = await press(at, page);
  assert.equal(res.status, 409);
  const redrawn = await text(res);
  assert.match(redrawn, /Sign in as attacker@evil\.test\?/, "the page names the address the button would now sign in");
  assert.match(redrawn, /Another sign-in link was opened/);
  assert.equal(hidden(redrawn, "link"), sha(theirs));
  assert.equal(asked("link/consume").length, 0);
  assert.equal(at.jar.get("__Host-luran_session"), undefined);
});

test("a session the browser already holds is sent with the consume, so the API can end it", async () => {
  const at = browser(SECURE);
  await press(at, await openLink(at, await request(at)));
  const old = at.jar.get("__Host-luran_session")!;
  await press(at, await openLink(at, await request(at)));
  assert.equal(asked("link/consume")[0].headers["x-luran-session"], undefined);
  assert.equal(asked("link/consume")[1].headers["x-luran-session"], old);
  assert.notEqual(at.jar.get("__Host-luran_session"), old);
});

test("after signing in, a saved cart goes back to the checkout; a hostile cart cookie does not", async () => {
  for (const [cookie, location] of [
    ["off_agbada:2.abc-DEF_1:50", "/_luran/checkout?items=off_agbada:2,abc-DEF_1:50"],
    ["off_agbada:2,evil", "/_luran/account"],
    ["off_agbada:51", "/_luran/account"],
    ["../../x:1", "/_luran/account"],
    [Array.from({ length: 41 }, (_, i) => `a${i}:1`).join("."), "/_luran/account"],
    [`${"a".repeat(64)}:1.`.repeat(30).slice(0, -1), "/_luran/account"],
  ]) {
    await shop.control("reset-orders", {});
    await shop.control("sign-in", { slug: "store-fashion", enabled: true });
    delete (globalThis as { __lsCheckoutLimits?: unknown }).__lsCheckoutLimits;
    const at = browser(SECURE);
    const page = await openLink(at, await request(at));
    at.jar.set("__Host-luran_cart", cookie);
    const res = await press(at, page);
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), location, cookie.slice(0, 60));
  }
});

test("a consume the API cannot answer keeps the link, so the buyer can press again", async () => {
  const at = browser(SECURE);
  const page = await openLink(at, await request(at));
  shop.stub.account = (call) => (call.url.endsWith("/consume") ? new Response("boom", { status: 500 }) : null);
  const res = await press(at, page);
  assert.equal(res.status, 502);
  assert.match(await text(res), /try again/i);
  assert.ok(at.jar.get("__Host-luran_link"));
  shop.stub.account = (call) => (call.url.endsWith("/consume") ? Response.json({ session: "not a session", expires_at: "x" }) : null);
  assert.equal((await press(at, await text(await at.get(confirm.GET, CONFIRM)))).status, 502);
  assert.equal(at.jar.get("__Host-luran_session"), undefined);
});

test("no token, session or address reaches a log or a URL the API records", async () => {
  const at = browser(SECURE);
  const token = await request(at);
  await press(at, await openLink(at, token));
  const session = at.jar.get("__Host-luran_session")!;
  await openLink(at, await request(at));
  const urls = shop.calls.map((c) => c.url).join("\n");
  const logs = shop.logs.join("\n");
  for (const secret of [token, session, "adaeze", "buyer.test"]) {
    assert.ok(!urls.toLowerCase().includes(secret.toLowerCase()), `in a URL: ${secret}`);
    assert.ok(!logs.toLowerCase().includes(secret.toLowerCase()), `in a log: ${secret}`);
  }
});

test("the pages work while the shop is offline, and only on a secure host of a shop with sign-in on", async () => {
  await shop.control("sign-in", { slug: "unpublished-demo", enabled: true });
  const offline = browser("unpublished-demo--secure.sites.test");
  assert.equal((await offline.get(signIn.GET, PAGE)).status, 200);

  await shop.control("sign-in", { slug: "store-fashion", enabled: false });
  delete (globalThis as { __lsSecureGate?: unknown }).__lsSecureGate;
  const at = browser(SECURE);
  for (const res of [await at.get(signIn.GET, PAGE), await at.get(confirm.GET, CONFIRM), await at.post(signIn.POST, PAGE, { email: EMAIL }), await at.post(confirm.POST, CONFIRM, {})]) {
    assert.equal(res.status, 404);
    assert.match(await text(res), /Sign-in is not available/);
  }
  assert.equal(shop.calls.filter((c) => c.url.includes("/account")).length, 0);
  assert.equal((await browser(PUBLIC).get(signIn.GET, PAGE)).status, 404);
  assert.equal((await browser(PUBLIC).get(confirm.GET, `${CONFIRM}?t=${"a".repeat(43)}`)).status, 404);
});
