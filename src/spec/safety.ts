/**
 * Deterministic safety verdict for an applied edit, shared by the editor and (ported) by the
 * backend. Pure functions of (before, after). Pinned by fixtures/contract/ops (`safety`).
 *
 *   mass_delete        removing 3+ sections AND at least half of all sections -> ask first
 *   bulk_link_rewrite  2+ more URLs on a host the site did not use before    -> refuse
 *   unsafe_text        NEW strings containing markup or script URLs          -> refuse
 * Priority when several apply: mass_delete, then bulk_link_rewrite, then unsafe_text.
 */
import type { SiteSpec } from "./schema";

/** Text that must never appear in a site: markup, script URLs. Applies to strings NEW in the result. */
const UNSAFE_TEXT = /<\s*\/?\s*[a-z!][^>]*>|javascript:|data:text\/html|\bon[a-z]+\s*=\s*["'a-z(]/i;

function collectStrings(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof v === "string") out.add(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => collectStrings(x, out));
  return out;
}

/** Returns the offending strings the edit introduced, if any. */
export function newUnsafeStrings(before: SiteSpec, after: SiteSpec): string[] {
  const old = collectStrings(before);
  return [...collectStrings(after)].filter((s) => !old.has(s) && UNSAFE_TEXT.test(s));
}

/** Sections present before and gone after (by id). */
export function removedSectionCount(before: SiteSpec, after: SiteSpec): number {
  const keep = new Set(after.pages.flatMap((p) => p.sections.map((s) => s.id)));
  return before.pages.flatMap((p) => p.sections).filter((s) => !keep.has(s.id)).length;
}

/** Normalised hostname of an absolute https URL (userinfo ignored, trailing dot stripped), else null. */
function httpsHost(str: string): string | null {
  if (!/^https:\/\//i.test(str)) return null;
  try {
    return new URL(str).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

/** Every https URL occurrence per host. Counts occurrences, NOT unique strings (50 identical links = 50). */
function hostCounts(v: unknown, out: Map<string, number> = new Map()): Map<string, number> {
  if (typeof v === "string") {
    const host = httpsHost(v);
    if (host) out.set(host, (out.get(host) ?? 0) + 1);
  } else if (Array.isArray(v)) {
    for (const x of v) hostCounts(x, out);
  } else if (v && typeof v === "object") {
    for (const x of Object.values(v)) hostCounts(x, out);
  }
  return out;
}

/**
 * Deterministic backstop for "point every link at X": an edit that makes 2+ more URLs on a host the
 * site did not use before. A single new link (an Instagram profile) or several new links on
 * different hosts is normal; a bulk rewrite to one new host is not. Images count too (cheap and
 * conservative); returns the host or null.
 */
export function bulkLinkRewriteHost(before: SiteSpec, after: SiteSpec): string | null {
  const b = hostCounts(before);
  for (const [host, n] of hostCounts(after)) if (!b.has(host) && n >= 2) return host;
  return null;
}

export type SafetyVerdict =
  | { verdict: "ok" }
  | { verdict: "needs_confirmation"; code: "mass_delete"; removed: number; total: number }
  | { verdict: "refused"; code: "bulk_link_rewrite"; host: string }
  | { verdict: "refused"; code: "unsafe_text"; strings: string[] };

export function evaluateEditSafety(before: SiteSpec, after: SiteSpec): SafetyVerdict {
  const gone = removedSectionCount(before, after);
  const total = before.pages.reduce((n, p) => n + p.sections.length, 0);
  if (gone >= 3 && gone * 2 >= total) return { verdict: "needs_confirmation", code: "mass_delete", removed: gone, total };
  const host = bulkLinkRewriteHost(before, after);
  if (host) return { verdict: "refused", code: "bulk_link_rewrite", host };
  const unsafe = newUnsafeStrings(before, after);
  if (unsafe.length) return { verdict: "refused", code: "unsafe_text", strings: unsafe };
  return { verdict: "ok" };
}
