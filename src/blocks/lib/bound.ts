/**
 * Data binding: live tenant data (`bound`, docs/public-api.md section 1.1) layered over the spec.
 * Pure and defensive: bound values pass the same rules as spec values (URL guard, patterns, lengths)
 * and any value that does not is ignored, falling back to the spec. Nothing here throws.
 */
import type { ImageRef, SiteSpec } from "@/spec";
import type { Bound, BoundOffering } from "@/api/schema";
import { SAFE_URL_RE } from "../../spec/url-rules";
import { safeImageSrc } from "./url-guard";

export const EMPTY_BOUND: Bound = {
  offerings: [],
  reviews: { summary: null, items: [] },
  hours: null,
  contact: { whatsapp: null, phone: null, email: null, address: null, geo: null, social: [] },
  collections: [],
};

const NETWORKS = new Set(["instagram", "facebook", "x", "tiktok", "youtube", "linkedin"]);
const clean = (s: string | null | undefined, max: number) => {
  if (!s) return undefined;
  const t = s.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return t && t.length <= max ? t : undefined;
};

const DAY_NAMES: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const fmt = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  const ap = h >= 12 ? "pm" : "am";
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""}${ap}`;
};

/** Text rows for opening hours: the API's `display`, else derived from `weekly` (consecutive equal days grouped). */
export function hoursRows(h: Bound["hours"]): { days: string; hours: string }[] {
  if (!h) return [];
  if (h.display.length) return h.display.map((d) => ({ days: d.days.slice(0, 60), hours: d.hours.slice(0, 60) }));
  const rows: { days: string[]; hours: string }[] = [];
  for (const d of h.weekly) {
    const text = d.opens && d.closes ? `${fmt(d.opens)} to ${fmt(d.closes)}` : "Closed";
    const last = rows[rows.length - 1];
    if (last && last.hours === text) last.days.push(DAY_NAMES[d.day]);
    else rows.push({ days: [DAY_NAMES[d.day]], hours: text });
  }
  return rows.map((r) => ({ days: r.days.length > 1 ? `${r.days[0]} to ${r.days[r.days.length - 1]}` : r.days[0], hours: r.hours }));
}

/** Contact, hours and footer data: a non-null, valid bound value wins over the spec's. */
export function withBoundContact(spec: SiteSpec, bound: Bound): SiteSpec {
  const b = bound.contact;
  const c = { ...spec.contact };
  if (b.whatsapp && /^[0-9]{8,15}$/.test(b.whatsapp)) c.whatsapp = b.whatsapp;
  const phone = clean(b.phone, 24);
  if (phone) c.phone = phone;
  const email = clean(b.email, 120);
  if (email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) c.email = email;
  const address = clean(b.address, 200);
  if (address) c.address = address;
  const social = b.social.filter((s) => NETWORKS.has(s.network) && SAFE_URL_RE.test(s.url)).slice(0, 6);
  if (social.length) c.social = social as typeof c.social;
  const rows = hoursRows(bound.hours);
  if (rows.length) c.hours = rows.map((r) => ({ days: r.days.slice(0, 40), hours: r.hours.slice(0, 40) }));
  return { ...spec, contact: c };
}

export type LiveItem = { id: string; name: string; description?: string; price?: { amount: number; currency: string }; image?: ImageRef; available: boolean };

/** A product card's live values. Spec values are the fallback; an unavailable offering is shown as such, never dropped. */
export function liveItem(
  item: { id: string; name: string; description?: string; price?: { amount: number; currency: string }; image?: ImageRef; offeringId?: string },
  bound: Bound,
): LiveItem {
  const o: BoundOffering | undefined = item.offeringId ? bound.offerings.find((x) => x.id === item.offeringId) : undefined;
  if (!o) return { id: item.id, name: item.name, description: item.description, price: item.price, image: item.image, available: true };
  const src = o.imageUrl ? safeImageSrc(o.imageUrl) : null;
  return {
    id: item.id,
    name: clean(o.name, 160) ?? item.name,
    description: clean(o.description, 1000) ?? item.description,
    price: o.price ?? item.price,
    image: src ? { src, alt: o.name } : item.image,
    available: o.available,
  };
}

export type LiveReview = { quote: string; author: string; rating: number; date: string };

/** Newest first, at most `limit`. Empty when the section does not opt in or the tenant has none. */
export function liveReviews(bound: Bound, enabled: boolean | undefined, limit = 12): LiveReview[] {
  if (!enabled) return [];
  return [...bound.reviews.items]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, limit)
    .map((r) => ({ quote: r.text, author: r.author, rating: r.rating, date: r.date }));
}

/** "Open now" from structured hours, evaluated in the business's own timezone. */
export function openStatus(h: NonNullable<Bound["hours"]>, now: Date): { open: boolean; text: string } | null {
  if (h.weekly.length === 0) return null;
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-GB", { timeZone: h.timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  } catch {
    return null;
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const dayKey = get("weekday").slice(0, 3).toLowerCase();
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  const today = h.weekly.find((d) => d.day === dayKey);
  if (today?.opens && today.closes && minutes >= toMin(today.opens) && minutes < toMin(today.closes)) {
    return { open: true, text: `Open now, closes ${fmt(today.closes)}` };
  }
  const order = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  const start = order.indexOf(dayKey);
  for (let i = 0; i < 7; i++) {
    const key = order[(start + i) % 7];
    const d = h.weekly.find((x) => x.day === key);
    if (!d?.opens || !d.closes) continue;
    if (i === 0 && minutes >= toMin(d.opens)) continue; // today's slot already passed
    return { open: false, text: i === 0 ? `Closed, opens ${fmt(d.opens)}` : i === 1 ? `Closed, opens tomorrow ${fmt(d.opens)}` : `Closed, opens ${DAY_NAMES[key]} ${fmt(d.opens)}` };
  }
  return { open: false, text: "Closed" };
}
