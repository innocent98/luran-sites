/**
 * The buyer's account on the secure address (`/_luran/account`): the paid orders, the details and saved addresses, sign out, delete.
 * Plain forms, no script. Every action needs this browser's token (./csrf.ts); deleting also needs the tick. Whose account it is comes
 * from the session cookie alone, and the API decides whether that is still a session. Everything shown was typed by someone: escaped.
 */
import { askAccount, askDelete, askSignOut, saveAccount, visitor } from "@/api/checkout-handlers";
import { MAX_ADDRESSES, type Account, type AccountOrder } from "@/api/account";
import type { Reply } from "@/api/checkout";
import { FIELD_ERRORS, validateBuyer } from "@/parts/pay";
import { csrfCookie, csrfMatches, newCsrfToken, readForm, saysOurs } from "./csrf";
import { day, stageCopy } from "./order";
import { esc } from "./page";
import { htmlResponse, redirect } from "./respond";
import { summary } from "./return";
import { CART_COOKIE, clearCookie, readSession, SESSION_COOKIE } from "./session";
import { ACCOUNT, back, csrfInput, noticeLine, say, signInShop, TOO_MANY, TRY_AGAIN, type SignInShop } from "./sign-in";
import type { ShopTheme } from "./theme";

const SIGN_IN = "/_luran/sign-in";
const TITLE = "Your account";
const REFUSED = "We could not accept that. Go back and try again.";
const STALE = "We could not check this form, so nothing was changed. Allow cookies for this page, then try again.";

type Details = { name: string; phone: string; addresses: string[] };
type Errors = Partial<Record<keyof Details, string>>;
type View = { status: number; notice?: string; saved?: boolean; values?: Details; errors?: Errors };

const signedOut = () => redirect(SIGN_IN, [clearCookie(SESSION_COOKIE)]);
const errorOf = (reply: Reply) => (reply.body as { error?: { details?: { fields?: Record<string, string> } } }).error ?? {};

function trouble(theme: ShopTheme, reply: Pick<Reply, "status" | "retryAfter">): Response {
  if (reply.status === 404) return say(theme, 404, TITLE, "Sign-in is not available for this shop.");
  return say(theme, reply.status, TITLE, reply.status === 429 ? TOO_MANY : TRY_AGAIN, `<p><a href="${ACCOUNT}">Try again</a></p>`, [], reply.retryAfter);
}

function orderCard(order: AccountOrder): string {
  const copy = stageCopy(order);
  const paidOn = day(order.paid_at);
  const facts = [`Reference: ${order.reference}`, paidOn && `Paid on ${paidOn}`, order.test && "Test order"].filter(Boolean).join(". ");
  return `<h3>${esc(copy.title)}</h3>
<p class="muted">${esc(facts)}</p>
${order.stage === "cancelled" ? `<p class="muted">${esc(copy.text)}</p>` : ""}
${summary(order)}`;
}

const error = (id: string, text: string | undefined) => (text ? `<small class="error" id="e-${id}">${esc(text)}</small>` : "");

function detailsForm(token: string, values: Details, errors: Errors): string {
  const boxes = values.addresses.length < MAX_ADDRESSES ? [...values.addresses, ""] : values.addresses;
  const input = (id: "name" | "phone", label: string, max: number, attrs: string) =>
    `<label class="field" for="f-${id}"><span>${label}</span><input id="f-${id}" name="${id}" maxlength="${max}" ${attrs}${errors[id] ? ` aria-invalid="true" aria-describedby="e-${id}"` : ""} value="${esc(values[id])}">${error(id, errors[id])}</label>`;
  // The newline after <textarea> is dropped by the parser; without it, one that starts the value would be.
  const areas = boxes.map((a, i) => `<label class="field" for="f-address-${i}"><span>${a ? `Address ${i + 1}` : "Add an address"}</span><textarea id="f-address-${i}" name="address" maxlength="500" autocomplete="street-address">\n${esc(a)}</textarea></label>`);
  return `<form method="post" action="${ACCOUNT}">
${csrfInput(token)}
${input("name", "Your name", 120, `type="text" autocomplete="name"`)}
${input("phone", "Phone number", 30, `type="tel" autocomplete="tel" inputmode="tel"`)}
<p class="muted">Up to ${MAX_ADDRESSES} saved addresses. Empty a box to remove that one.</p>
${areas.join("\n")}
${error("address", errors.addresses)}
<button class="button" type="submit" name="action" value="save">Save</button>
</form>`;
}

function accountPage(theme: ShopTheme, account: Account, view: View): Response {
  const token = newCsrfToken();
  const values = view.values ?? { name: account.name, phone: account.phone, addresses: account.addresses };
  const form = (inner: string) => `<form method="post" action="${ACCOUNT}">\n${csrfInput(token)}\n${inner}\n</form>`;
  const button = (action: string, label: string) => `<button class="button second" type="submit" name="action" value="${action}">${label}</button>`;
  const body = `<h1>${TITLE}</h1>
<p class="muted">Signed in as <strong>${esc(account.email)}</strong></p>
${view.saved ? `<p class="notice" role="status">Saved.</p>` : ""}
${noticeLine(view.notice)}
<h2>Your orders</h2>
${account.orders.length ? account.orders.map(orderCard).join("\n") : `<p class="muted">No paid orders yet.</p>`}
<h2>Your details</h2>
${detailsForm(token, values, view.errors ?? {})}
<h2>Sign out</h2>
${form(`${button("signout", "Sign out")}\n${button("everywhere", "Sign out on every device")}`)}
<h2>Delete your account</h2>
<p>This removes your saved details and signs you out everywhere. The shop keeps its records of your orders.</p>
${form(`<label class="choice"><input type="checkbox" name="confirm" value="yes" required><span>Yes, delete my account</span></label>\n${button("delete", "Delete my account")}`)}
${back(theme)}`;
  return htmlResponse(theme, view.status, { title: TITLE, body }, {}, [csrfCookie(token)]);
}

/** The account as the API has it now, drawn; or where to go instead. */
async function draw(at: SignInShop, req: Request, session: string, view: View): Promise<Response> {
  const { theme } = at.shop;
  const who = visitor(req, at.host, "account");
  if ("stop" in who) return trouble(theme, who.stop);
  const reply = await askAccount(at.host, who.ip, session);
  if (reply.status === 401) return signedOut();
  if (reply.status !== 200) return trouble(theme, reply);
  return accountPage(theme, (reply.body as { account: Account }).account, view);
}

export async function showAccount(req: Request, rawHost: string): Promise<Response> {
  const at = await signInShop(rawHost);
  if (at instanceof Response) return at;
  const session = readSession(req.headers.get("cookie"));
  if (!session) return redirect(SIGN_IN);
  return draw(at, req, session, { status: 200, saved: new URL(req.url).searchParams.get("saved") === "1" });
}

// ---------------------------------------------------------------- the forms

const typed = (v: string) => v.replace(/\r\n?/g, "\n").trim();
const chars = (v: string) => Array.from(v).length;

function check(details: Details): Errors {
  const errors: Errors = {};
  // The checkout's own rules, applied to what was filled in: everything here is optional.
  const rules = validateBuyer(details);
  const found = rules.ok ? {} : rules.errors;
  if (details.name && found.name) errors.name = found.name;
  if (details.phone && (found.phone || chars(details.phone) > 30)) errors.phone = found.phone ?? FIELD_ERRORS.phone.too_long;
  if (details.addresses.length > MAX_ADDRESSES) errors.addresses = `Save ${MAX_ADDRESSES} addresses at most.`;
  else if (details.addresses.some((a) => chars(a) > 500)) errors.addresses = FIELD_ERRORS.address.too_long;
  return errors;
}

export async function submitAccount(req: Request, rawHost: string): Promise<Response> {
  const at = await signInShop(rawHost);
  if (at instanceof Response) return at;
  const { host, shop } = at;
  const { theme } = shop;
  const sent = await readForm(req, host);
  if (typeof sent === "number") return say(theme, sent, TITLE, sent === 413 ? "That is too much to save at once. Shorten an address and try again." : REFUSED);
  const cookies = req.headers.get("cookie");
  const session = readSession(cookies);
  if (!session) return redirect(SIGN_IN);

  const action = sent.get("action");
  const details: Details = { name: typed(sent.get("name") ?? ""), phone: typed(sent.get("phone") ?? ""), addresses: sent.getAll("address").map(typed).filter(Boolean) };
  const keep = action === "save" ? details : undefined;
  if (!csrfMatches(cookies, sent.get("csrf"))) return draw(at, req, session, { status: 403, notice: STALE, values: saysOurs(req.headers, host) ? keep : undefined });
  if (action !== "save" && action !== "signout" && action !== "everywhere" && action !== "delete") return say(theme, 400, TITLE, REFUSED);
  if (action === "delete" && sent.get("confirm") !== "yes") return draw(at, req, session, { status: 422, notice: "Tick the box to delete your account." });
  if (action === "save") {
    const errors = check(details);
    if (Object.keys(errors).length) return draw(at, req, session, { status: 422, notice: "Please check the highlighted fields.", values: details, errors });
  }

  const who = visitor(req, host, "account");
  if ("stop" in who) return trouble(theme, who.stop);

  if (action === "save") {
    const reply = await saveAccount(host, who.ip, session, details);
    if (reply.status === 200) return redirect(`${ACCOUNT}?saved=1`);
    if (reply.status === 401) return signedOut();
    if (reply.status === 422) {
      const fields = errorOf(reply).details?.fields ?? {};
      const errors: Errors = {
        ...(fields.name ? { name: FIELD_ERRORS.name.too_long } : {}),
        ...(fields.phone ? { phone: FIELD_ERRORS.phone.invalid } : {}),
        ...(fields.addresses ? { addresses: FIELD_ERRORS.address.too_long } : {}),
      };
      return draw(at, req, session, { status: 422, notice: "Please check the highlighted fields.", values: details, errors });
    }
    return draw(at, req, session, { status: reply.status, notice: reply.status === 429 ? TOO_MANY : TRY_AGAIN, values: details });
  }

  const gone = [clearCookie(SESSION_COOKIE), clearCookie(CART_COOKIE)];
  if (action === "delete") {
    const reply = await askDelete(host, who.ip, session);
    if (reply.status === 204) return say(theme, 200, TITLE, "Your account is deleted. The shop keeps its records of your orders; signing in with the same email address shows them again.", "", gone);
    if (reply.status === 401) return signedOut();
    return draw(at, req, session, { status: reply.status, notice: "We could not delete your account just now. Please try again." });
  }

  const everywhere = action === "everywhere";
  const reply = await askSignOut(host, who.ip, session, everywhere);
  // Signing out here only forgets the cookie, which is done whatever the API said. Ending the others is the API's to do.
  if (!everywhere) return say(theme, 200, TITLE, "You are signed out.", "", gone);
  if (reply.status === 204) return say(theme, 200, TITLE, "You are signed out on every device.", "", gone);
  if (reply.status === 401) return say(theme, 401, TITLE, "Your sign-in had already ended. Sign in again to sign out your other devices.", `<p><a href="${SIGN_IN}">Sign in</a></p>`, gone);
  return draw(at, req, session, { status: reply.status, notice: "We could not sign you out everywhere. Please try again." });
}
