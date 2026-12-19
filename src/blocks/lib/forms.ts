/**
 * Forms and the "Report this site" link: pure helpers, no throwing.
 *
 * `collectionFor` is the ONLY way a block reaches `bound.collections`: each entry is validated on its own (one bad
 * form never hides the others), so the markup built from it contains only values that passed the rules below.
 */
import type { Bound, BoundCollection } from "@/api/schema";
import { BoundCollection as BoundCollectionSchema } from "@/api/schema";

/** The active form with this key, or null (not found, archived, malformed). */
export function collectionFor(bound: Bound, key: string): BoundCollection | null {
  for (const raw of bound.collections) {
    if (!raw || typeof raw !== "object" || (raw as { key?: unknown }).key !== key) continue;
    const parsed = BoundCollectionSchema.safeParse(raw);
    if (!parsed.success) return null;
    const c = parsed.data;
    const names = new Set(c.fields.map((f) => f.name));
    if (names.size !== c.fields.length) return null;
    if (c.fields.some((f) => (f.type === "select") !== Boolean(f.choices))) return null;
    return c;
  }
  return null;
}

/** HTML input mode for a field type (mobile keyboards matter for Nigerian visitors on phones). */
export const INPUT: Record<BoundCollection["fields"][number]["type"], { type: string; inputMode?: "tel" | "email" | "decimal"; autoComplete?: string }> = {
  text: { type: "text" },
  textarea: { type: "text" },
  email: { type: "email", inputMode: "email", autoComplete: "email" },
  phone: { type: "tel", inputMode: "tel", autoComplete: "tel" },
  select: { type: "text" },
  checkbox: { type: "checkbox" },
  number: { type: "text", inputMode: "decimal" },
  date: { type: "date" },
};

export const DEFAULT_REPORT_URL = "https://luranai.com/report-site";

/**
 * Where "Report this site" leads: a Luran-hosted form. Configurable with LURAN_REPORT_URL, which must be an https
 * URL without credentials, a query or a fragment; anything else falls back to the default (a typo in the env must
 * never produce a broken or unsafe link on every tenant site). The site's host is appended as `?site=<host>`.
 */
export function reportUrl(host: string, base: string | undefined = process.env.LURAN_REPORT_URL): string {
  let u: URL;
  try {
    u = new URL(base && base.trim() ? base.trim() : DEFAULT_REPORT_URL);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) u = new URL(DEFAULT_REPORT_URL);
  } catch {
    u = new URL(DEFAULT_REPORT_URL);
  }
  u.searchParams.set("site", host);
  return u.toString();
}
