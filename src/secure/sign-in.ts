/**
 * Signing in by emailed link on the secure address: plain HTML forms, no script, no password.
 *   /_luran/sign-in          an email field. The answer is one fixed page, whoever the address belongs to
 *   /_luran/sign-in/confirm  the emailed link. `?t=<token>` becomes a cookie and a clean address with NO API call (a mail scanner uses
 *                            nothing up); the page then names the address and only its button consumes the link
 * The link signs in only the browser that opens it. The button's form names the link it was drawn for, so a link opened afterwards
 * cannot be confirmed from an older page. No token, session or address is written to a log or into a URL the API records.
 */
import { askAccount, askConsume, askLink, askPeek, visitor } from "@/api/checkout-handlers";
import type { Account } from "@/api/account";
import type { Reply } from "@/api/checkout";
import { hostParam } from "@/bundle/load";
import { EMAIL } from "@/parts/pay";
import { csrfCookie, csrfMatches, newCsrfToken, readForm, saysOurs } from "./csrf";
import { isSecureHost } from "./host";
import { esc } from "./page";
import { findShop, htmlResponse, notFound, redirect } from "./respond";
import { clearCookie, LINK_COOKIE, linkCookie, linkHash, readCartItems, readLink, readSession, SESSION_COOKIE, sessionCookie, TOKEN } from "./session";
import { defaultTheme, type SecureShop, type ShopTheme } from "./theme";

const PATH = "/_luran/sign-in";
const CONFIRM = "/_luran/sign-in/confirm";
export const ACCOUNT = "/_luran/account";
const MAX_EMAIL = 254;

export const TOO_MANY = "Too many attempts. Wait a minute, then try again.";
export const TRY_AGAIN = "We could not do that just now. Please try again in a minute.";
const UNAVAILABLE = "Sign-in is not available for this shop.";
const REFUSED = "We could not accept that. Go back and try again.";
const STALE = "We could not check this form, so nothing was sent. Allow cookies for this page, then try again.";
const STALE_CONFIRM = "We could not check this form, so you are not signed in. Allow cookies for this page, then press Sign in again.";
const OTHER_LINK = "Another sign-in link was opened in this browser. Check the address above before you sign in.";
const NO_LINK = "Open the link in your email on this device. If you just did, allow cookies for this page.";
const GONE = "This link is no longer valid. A link works once, for 10 minutes.";
const BAD_EMAIL = "Enter a valid email address.";

export const back = (theme: ShopTheme) => `<p><a href="${esc(theme.home)}">Back to the shop</a></p>`;
export const noticeLine = (text: string | undefined) => (text ? `<p class="notice error" role="alert">${esc(text)}</p>` : "");
export const csrfInput = (token: string) => `<input type="hidden" name="csrf" value="${token}">`;
const newLink = `<p><a href="${PATH}">Ask for a new link</a></p>`;

/** A page with one thing to say. */
export const say = (theme: ShopTheme, status: number, title: string, text: string, more = "", cookies: string[] = [], retryAfter?: string): Response =>
  htmlResponse(theme, status, { title, body: `<h1>${esc(title)}</h1>\n<p class="notice" role="status">${esc(text)}</p>\n${more}\n${back(theme)}` }, retryAfter ? { "retry-after": retryAfter } : {}, cookies);

export type SignInShop = { host: string; shop: SecureShop };

/** The shop of a secure host where sign-in is on (offline shops too: a buyer still has orders), or the answer to give instead. */
export async function signInShop(rawHost: string): Promise<Response | SignInShop> {
  const found = await findShop(rawHost);
  if (found === "not_found") return notFound();
  if (found === "unavailable") return htmlResponse(defaultTheme(""), 503, { title: "Sign in", body: `<h1>We could not load this shop</h1><p>Please try again in a minute.</p>` });
  return found.shop.signIn.enabled ? found : say(found.shop.theme, 404, "Sign in", UNAVAILABLE);
}

// ---------------------------------------------------------------- asking for a link

type Ask = { status: number; title?: string; email?: string; error?: string; notice?: string; retryAfter?: string; cookies?: string[]; more?: string };

/** The email form. The checkout of a shop that requires sign-in shows it in its own place. */
export function signInPage(theme: ShopTheme, ask: Ask): Response {
  const token = newCsrfToken();
  const title = ask.title ?? "Sign in";
  const error = ask.error ? ` aria-invalid="true" aria-describedby="e-email"` : "";
  const body = `<h1>${esc(title)}</h1>
${noticeLine(ask.notice)}
<p>We email you a link. There is no password.</p>
<form method="post" action="${PATH}">
${csrfInput(token)}
<label class="field" for="f-email"><span>Email address</span><input id="f-email" name="email" maxlength="${MAX_EMAIL}" type="email" autocomplete="email" required${error} value="${esc(ask.email ?? "")}">${ask.error ? `<small class="error" id="e-email">${esc(ask.error)}</small>` : ""}</label>
<button class="button" type="submit">Email me a sign-in link</button>
</form>
${ask.more ?? ""}
${back(theme)}`;
  return htmlResponse(theme, ask.status, { title, body }, ask.retryAfter ? { "retry-after": ask.retryAfter } : {}, [csrfCookie(token), ...(ask.cookies ?? [])]);
}

export async function showSignIn(_req: Request, rawHost: string): Promise<Response> {
  const at = await signInShop(rawHost);
  return at instanceof Response ? at : signInPage(at.shop.theme, { status: 200 });
}

export async function submitSignIn(req: Request, rawHost: string): Promise<Response> {
  const at = await signInShop(rawHost);
  if (at instanceof Response) return at;
  const { host, shop } = at;
  const { theme } = shop;
  const sent = await readForm(req, host);
  if (typeof sent === "number") return say(theme, sent, "Sign in", REFUSED);
  const email = (sent.get("email") ?? "").trim();
  if (!csrfMatches(req.headers.get("cookie"), sent.get("csrf"))) return signInPage(theme, { status: 403, notice: STALE, email: saysOurs(req.headers, host) ? email : "" });
  if (!EMAIL.test(email) || Array.from(email).length > MAX_EMAIL) return signInPage(theme, { status: 422, email, error: BAD_EMAIL });

  const who = visitor(req, host, "signin");
  if ("stop" in who) return signInPage(theme, { status: who.stop.status, email, notice: who.stop.status === 429 ? TOO_MANY : TRY_AGAIN, retryAfter: who.stop.retryAfter });
  const reply = await askLink(host, who.ip, email);
  if (reply.status === 202) {
    return say(theme, 200, "Check your email", "If the address is right, a sign-in link is on its way. Open the link on this device. It works once, for 10 minutes.", `<p class="muted">Nothing after a few minutes? Check your spam folder, or ask again.</p>\n<p><a href="${PATH}">Use another address</a></p>`);
  }
  if (reply.status === 404) return say(theme, 404, "Sign in", UNAVAILABLE);
  if (reply.status === 422) return signInPage(theme, { status: 422, email, error: BAD_EMAIL });
  return signInPage(theme, { status: reply.status, email, notice: reply.status === 429 ? TOO_MANY : TRY_AGAIN, retryAfter: reply.retryAfter });
}

// ---------------------------------------------------------------- the emailed link

/** The answer when a call about a link failed for a reason that is not the link's. */
function linkTrouble(theme: ShopTheme, reply: Pick<Reply, "status" | "retryAfter">): Response {
  if (reply.status === 404) return say(theme, 404, "Sign in", UNAVAILABLE);
  return say(theme, reply.status, "Sign in", reply.status === 429 ? TOO_MANY : TRY_AGAIN, `<p><a href="${CONFIRM}">Try again</a></p>`, [], reply.retryAfter);
}
const isGone = (reply: Reply) => reply.status === 404 && (reply.body as { error?: { code?: string } }).error?.code === "link_invalid";
const goneAndForgotten = (theme: ShopTheme) => say(theme, 404, "Sign in", GONE, newLink, [clearCookie(LINK_COOKIE)]);
const noLink = (theme: ShopTheme) => say(theme, 200, "Sign in", NO_LINK, newLink);

/** "Sign in as <address>?" for the link this browser now holds, and who it is signed in as. */
async function confirmPage(at: SignInShop, req: Request, link: string, status: number, notice?: string): Promise<Response> {
  const { host, shop } = at;
  const { theme } = shop;
  const who = visitor(req, host, "account");
  if ("stop" in who) return linkTrouble(theme, who.stop);
  const reply = await askPeek(host, who.ip, link);
  if (isGone(reply)) return goneAndForgotten(theme);
  if (reply.status !== 200) return linkTrouble(theme, reply);
  const { email } = reply.body as { email: string };

  const cookies: string[] = [];
  let current: string | null = null;
  const session = readSession(req.headers.get("cookie"));
  if (session) {
    const account = await askAccount(host, who.ip, session);
    if (account.status === 200) current = (account.body as { account: Account }).account.email;
    else if (account.status === 401) cookies.push(clearCookie(SESSION_COOKIE));
  }
  const signedIn = !current ? "" : current === email ? `<p class="notice">You are already signed in as <strong>${esc(current)}</strong>.</p>` : `<p class="notice">You are signed in as <strong>${esc(current)}</strong>. Signing in here signs that account out of this browser.</p>`;
  const token = newCsrfToken();
  const body = `${noticeLine(notice)}
<h1>Sign in as ${esc(email)}?</h1>
<p>Not your address? Close this page.</p>
${signedIn}
<form method="post" action="${CONFIRM}">
${csrfInput(token)}
<input type="hidden" name="link" value="${linkHash(link)}">
<button class="button" type="submit">Sign in</button>
</form>
${back(theme)}`;
  return htmlResponse(theme, status, { title: "Sign in", body }, {}, [csrfCookie(token), ...cookies]);
}

export async function showConfirm(req: Request, rawHost: string): Promise<Response> {
  const host = hostParam(rawHost);
  if (!host || !isSecureHost(host)) return notFound();
  const sent = new URL(req.url).searchParams.getAll("t");
  // Before anything is asked of the API: a clean address, whatever else the link carried.
  if (sent.length === 1 && TOKEN.test(sent[0])) return redirect(CONFIRM, [linkCookie(sent[0])]);
  if (sent.length) return say(defaultTheme(""), 404, "Sign in", GONE, newLink);
  const at = await signInShop(host);
  if (at instanceof Response) return at;
  const link = readLink(req.headers.get("cookie"));
  return link ? confirmPage(at, req, link, 200) : noLink(at.shop.theme);
}

/** The only place a link is consumed. */
export async function submitConfirm(req: Request, rawHost: string): Promise<Response> {
  const at = await signInShop(rawHost);
  if (at instanceof Response) return at;
  const { host, shop } = at;
  const { theme } = shop;
  const sent = await readForm(req, host);
  if (typeof sent === "number") return say(theme, sent, "Sign in", REFUSED);
  const cookies = req.headers.get("cookie");
  const link = readLink(cookies);
  if (!link) return noLink(theme);
  if (!csrfMatches(cookies, sent.get("csrf"))) return confirmPage(at, req, link, 403, STALE_CONFIRM);
  if (sent.get("link") !== linkHash(link)) return confirmPage(at, req, link, 409, OTHER_LINK);

  const who = visitor(req, host, "account");
  if ("stop" in who) return linkTrouble(theme, who.stop);
  const reply = await askConsume(host, who.ip, link, readSession(cookies));
  if (isGone(reply)) return goneAndForgotten(theme);
  if (reply.status !== 200) return linkTrouble(theme, reply);
  // Back to the cart that was being checked out, where this shop can still sell.
  const items = shop.state === "published" && shop.bundle ? readCartItems(cookies) : null;
  return redirect(items ? `/_luran/checkout?items=${items}` : ACCOUNT, [sessionCookie((reply.body as { session: string }).session), clearCookie(LINK_COOKIE)]);
}
