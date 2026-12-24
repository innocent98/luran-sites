/** The pure rules of `<luran-nav>` (no DOM, so they are unit-tested in Node). */
import { clampInt, clip } from "./logic";

/** The menu button's accessible name: the tenant's `label` (at most 30 characters) or "Menu". */
export const navLabel = (v: string | null | undefined): string => clip(v, 30) || "Menu";

/** The screen width (px) below which the menu collapses into the hamburger: 600 to 1200, default 860. */
export const navBreakpoint = (v: string | null | undefined): number => clampInt(v, 600, 1200, 860);

export type NavMode = "mobile" | "desktop";
export const navMode = (narrow: boolean): NavMode => (narrow ? "mobile" : "desktop");

/** Is `href` this page? Same path (a trailing slash and a #fragment or ?query do not matter); never for another site or a mail/phone link. */
export function isCurrentPage(href: string | null | undefined, pathname: string): boolean {
  const h = (href ?? "").trim();
  if (!h.startsWith("/") || h.startsWith("//")) return false;
  const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, "") : p) || "/";
  return norm(h.split(/[?#]/)[0]) === norm(pathname.split(/[?#]/)[0]);
}
