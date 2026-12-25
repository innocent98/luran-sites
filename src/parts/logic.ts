/**
 * The pure rules of the parts runtime: attribute limits, field lists, price and link building, opening hours.
 * No DOM here, so every rule is unit-tested in Node. Anything that reaches a URL or the page goes through these.
 */

export type Hours = { timezone: string; weekly: { day: "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"; opens: string | null; closes: string | null }[]; display: { days: string; hours: string }[] };

const cp = (s: string) => Array.from(s);

/** Trimmed text of at most `max` code points; null and undefined are "". */
export function clip(v: string | null | undefined, max: number): string {
  return v == null ? "" : cp(v.trim()).slice(0, max).join("");
}

/** An integer attribute clamped to [lo, hi]; anything that is not plain digits (an optional minus sign allowed) is `dflt`. */
export function clampInt(v: string | null | undefined, lo: number, hi: number, dflt: number): number {
  if (v == null || !/^\s*-?\d{1,9}(\.\d+)?\s*$/.test(v)) return dflt;
  const n = Math.trunc(Number(v));
  return Math.min(hi, Math.max(lo, n));
}

/** An enumerated attribute (case-insensitive); anything else is `dflt`. */
export function oneOf<T extends string>(v: string | null | undefined, allowed: readonly T[], dflt: T): T {
  const x = (v ?? "").trim().toLowerCase();
  return (allowed as readonly string[]).includes(x) ? (x as T) : dflt;
}

// ---------------------------------------------------------------- forms
const SECRET_WORDS = new Set(["password", "passcode", "pass", "pin", "cvv", "cvc", "card", "otp", "bvn", "ssn", "secret", "token"]);
/** True when a hyphen-separated name contains a whole secret word (so "shipping" is fine, "card-details" is not). */
const secretLike = (name: string) => name.toLowerCase().split(/[-_]/).some((w) => SECRET_WORDS.has(w));

/** The form key: the contract pattern `[a-z0-9-]{1,40}`, and never a secret-like name. */
export function safeFormName(v: string | null | undefined): string | null {
  const n = (v ?? "").trim();
  return /^[a-z0-9-]{1,40}$/.test(n) && !secretLike(n) ? n : null;
}

export type FieldType = "text" | "email" | "phone" | "textarea" | "date" | "time" | "number" | "select";
export type FieldSpec = { name: string; type: FieldType; label: string; choices?: string[] };

const KNOWN: Record<string, { type: FieldType; label: string }> = {
  name: { type: "text", label: "Name" },
  email: { type: "email", label: "Email" },
  phone: { type: "phone", label: "Phone" },
  message: { type: "textarea", label: "Message" },
  date: { type: "date", label: "Date" },
  time: { type: "time", label: "Time" },
  number: { type: "number", label: "Number" },
  // A delivery address for an order or enquiry form: free text over a few lines, optional like every field on the part.
  address: { type: "textarea", label: "Delivery address" },
};
const MAX_FIELDS = 12;
const MAX_CHOICES = 20;

/**
 * `fields="name,email,select:A|B|C"` -> the fields to draw, or null when nothing may be drawn (a secret-like token anywhere
 * refuses the whole form; unknown tokens are dropped; none left means no form at all, never an empty one).
 */
export function parseFields(attr: string | null | undefined): FieldSpec[] | null {
  const raw = (attr == null || attr.trim() === "" ? "name,phone,message" : attr).split(",").map((t) => t.trim()).filter(Boolean);
  const out: FieldSpec[] = [];
  for (const tok of raw) {
    const [head, ...rest] = tok.split(":");
    const key = head.trim().toLowerCase();
    if (secretLike(key)) return null;
    if (out.some((f) => f.name === (key === "select" ? "choice" : key))) continue;
    if (key === "select") {
      const choices = rest.join(":").split("|").map((c) => clip(c, 80)).filter(Boolean).slice(0, MAX_CHOICES);
      if (choices.length) out.push({ name: "choice", type: "select", label: "Choose one", choices });
    } else if (KNOWN[key] && rest.length === 0) {
      out.push({ name: key, ...KNOWN[key] });
    }
    if (out.length >= MAX_FIELDS) break;
  }
  return out.length ? out : null;
}

// ---------------------------------------------------------------- money and links
export function formatPrice(price: { amount: number; currency: string } | null | undefined, lang: string): string {
  if (!price || !Number.isFinite(price.amount)) return "";
  try {
    return new Intl.NumberFormat(lang || "en", { style: "currency", currency: price.currency, minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(price.amount);
  } catch {
    return `${price.currency} ${price.amount}`;
  }
}

/** `https://wa.me/<digits>?text=...` from a stored number; null unless it is 8 to 15 digits. The host is fixed. */
export function waLink(number: string | null | undefined, text: string): string | null {
  const digits = (number ?? "").replace(/[\s()+.-]/g, "");
  if (!/^\d{8,15}$/.test(digits)) return null;
  const t = clip(text, 700);
  return `https://wa.me/${digits}${t ? `?text=${encodeURIComponent(t)}` : ""}`;
}

/** "Cart: 2 x Shirt, 1 x Cap" from the `luran-cart` localStorage value (written by the checkout part); "" when absent or odd. */
export function cartSummary(stored: string | null): string {
  if (!stored) return "";
  let data: unknown;
  try {
    data = JSON.parse(stored);
  } catch {
    return "";
  }
  const items = (data as { items?: unknown })?.items;
  if (!Array.isArray(items)) return "";
  const lines: string[] = [];
  for (const it of items.slice(0, 20)) {
    const { name, qty } = (it ?? {}) as { name?: unknown; qty?: unknown };
    if (typeof name === "string" && typeof qty === "number" && Number.isInteger(qty) && qty >= 1 && qty <= 50) lines.push(`${qty} x ${clip(name, 40)}`);
  }
  return lines.length ? clip(`Cart: ${lines.join(", ")}`, 400) : "";
}

// ---------------------------------------------------------------- opening hours
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Open at `now` in the tenant's timezone? true / false, or null when it cannot be told (no hours, unknown timezone). Overnight shifts carry past midnight. */
export function isOpenNow(h: Hours, now: Date): boolean | null {
  if (!h.weekly.length) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: h.timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  } catch {
    return null;
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const dayIdx = DAYS.indexOf(get("weekday").slice(0, 3).toLowerCase() as (typeof DAYS)[number]);
  if (dayIdx < 0) return null;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  const today = h.weekly.find((w) => w.day === DAYS[dayIdx]);
  const yesterday = h.weekly.find((w) => w.day === DAYS[(dayIdx + 6) % 7]);
  if (today?.opens && today.closes) {
    const o = toMin(today.opens);
    const c = toMin(today.closes);
    if (c > o ? minutes >= o && minutes < c : minutes >= o) return true; // overnight: open from `o` until midnight here
  }
  if (yesterday?.opens && yesterday.closes) {
    const o = toMin(yesterday.opens);
    const c = toMin(yesterday.closes);
    if (c <= o && minutes < c) return true; // yesterday's overnight shift still running
  }
  return false;
}
