/**
 * What the API answers about buyer sign-in and the account (`/public/sites/{host}/account...`), as the secure pages may use it. Pure.
 * Only documented codes and fields pass; the words a buyer reads are the pages' own. A token is never part of an answer here, and a
 * session is only the value the confirm page puts in its cookie.
 */
import { clip } from "@/parts/logic";
import { mapOrderTrack, type Reply, type TrackedOrder } from "./checkout";

export type AccountOrder = TrackedOrder & { test: boolean };
export type Account = { email: string; name: string; phone: string; addresses: string[]; orders: AccountOrder[] };
export const MAX_ADDRESSES = 5;
const MAX_ORDERS = 50;
const SESSION = /^[A-Za-z0-9_-]{43}$/;

const record = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
const fail = (status: number, code: string, extra: { retryAfter?: string; fields?: Record<string, string> } = {}): Reply => ({
  status,
  body: { error: { code, ...(extra.fields ? { details: { fields: extra.fields } } : {}) } },
  ...(extra.retryAfter ? { retryAfter: extra.retryAfter } : {}),
});
const codeOf = (body: unknown) => record(record(body).error).code;

/** Every refusal the calls share. Anything undocumented (a 404 from an API without these paths included) is "try again". */
function refused(status: number, body: unknown, retryAfter: string | null): Reply {
  const code = codeOf(body);
  if (status === 429) return fail(429, "rate_limited", { retryAfter: String(Math.max(1, Math.min(3600, Number(retryAfter) || 60))) });
  if (status === 404 && (code === "sign_in_unavailable" || code === "site_not_found")) return fail(404, "sign_in_unavailable");
  if (status === 401 && code === "session_expired") return fail(401, "session_expired");
  return fail(502, "unavailable");
}

/** `POST account/link`: 202 whether or not the address is known. */
export function mapLinkRequest(status: number, body: unknown, retryAfter: string | null): Reply {
  if (status === 202) return { status: 202, body: {} };
  if (status === 422 && codeOf(body) === "validation_failed") return fail(422, "validation_failed");
  return refused(status, body, retryAfter);
}

const linkInvalid = (status: number, body: unknown) => status === 404 && codeOf(body) === "link_invalid";

/** `POST account/link/peek`: whose link this is. */
export function mapPeek(status: number, body: unknown, retryAfter: string | null): Reply {
  const email = record(body).email;
  // The address is shown whole or not at all: nobody is asked to confirm a shortened one.
  if (status === 200) return typeof email === "string" && email.includes("@") && email.length <= 320 ? { status: 200, body: { email } } : fail(502, "unavailable");
  if (linkInvalid(status, body)) return fail(404, "link_invalid");
  return refused(status, body, retryAfter);
}

/** `POST account/link/consume`: a session, which must be the shape a cookie may hold. */
export function mapConsume(status: number, body: unknown, retryAfter: string | null): Reply {
  const session = record(body).session;
  if (status === 200) return typeof session === "string" && SESSION.test(session) ? { status: 200, body: { session } } : fail(502, "unavailable");
  if (linkInvalid(status, body)) return fail(404, "link_invalid");
  return refused(status, body, retryAfter);
}

const line = (v: unknown, max: number) => (typeof v === "string" ? clip(v, max) : "");
/** An address keeps its lines. */
const block = (v: unknown, max: number) => (typeof v === "string" ? Array.from(v.replace(/\r\n?/g, "\n").trim()).slice(0, max).join("") : "");

/** `GET account`: the details and the paid orders, each read as the tracking page reads one (no buyer field passes). */
export function mapAccount(status: number, body: unknown, retryAfter: string | null): Reply {
  if (status !== 200) return refused(status, body, retryAfter);
  const account = record(record(body).account);
  const orders = record(body).orders;
  if (typeof account.email !== "string" || !account.email.includes("@") || account.email.length > 320 || !Array.isArray(orders)) return fail(502, "unavailable");
  const seen: AccountOrder[] = [];
  for (const raw of orders.slice(0, MAX_ORDERS)) {
    const read = mapOrderTrack(200, { order: raw }, null);
    if (read.status === 200) seen.push({ ...(read.body as { order: TrackedOrder }).order, test: record(raw).test === true });
  }
  const addresses = (Array.isArray(account.addresses) ? account.addresses : []).map((a) => block(a, 500)).filter(Boolean).slice(0, MAX_ADDRESSES);
  return { status: 200, body: { account: { email: account.email, name: line(account.name, 120), phone: line(account.phone, 40), addresses, orders: seen } satisfies Account } };
}

const SAVED_FIELDS = ["name", "phone", "addresses"];

/** `PUT account`. */
export function mapSaved(status: number, body: unknown, retryAfter: string | null): Reply {
  if (status === 200) return { status: 200, body: {} };
  if (status === 422 && codeOf(body) === "validation_failed") {
    const sent = record(record(record(body).error).details).fields;
    const fields = Object.fromEntries(Object.entries(record(sent)).filter(([k, v]) => SAVED_FIELDS.includes(k.split(".")[0]) && typeof v === "string").map(([k, v]) => [k.split(".")[0], String(v)]));
    return fail(422, "validation_failed", { fields });
  }
  return refused(status, body, retryAfter);
}

/** `POST account/sign-out` and `POST account/delete`: 204. */
export function mapDone(status: number, body: unknown, retryAfter: string | null): Reply {
  return status === 204 ? { status: 204, body: {} } : refused(status, body, retryAfter);
}
