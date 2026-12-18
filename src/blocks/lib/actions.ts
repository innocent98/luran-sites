/**
 * Action resolver: turns a SiteSpec `Action` into something the renderer can safely draw.
 * Pure and framework-free so it is unit-tested directly.
 *
 *  link      -> href (external https links open in a new tab, rel="noopener noreferrer")
 *  whatsapp  -> https://wa.me/<contact.whatsapp>?text=<message>
 *  chat      -> open the Luran widget (client side), optional first prompt
 *  anchor    -> #id on the same page, or /<page>#id when the section lives on another page
 *  call      -> tel:<contact.phone>
 *
 * Returns null when the action cannot be honoured (no WhatsApp number, chat disabled, a URL that
 * fails the allowlist, an anchor to a missing section): the caller then renders nothing, so a
 * site never shows a dead button.
 */
import type { Action, SiteSpec } from "@/spec";
import { isExternalHref, safeHref, safeWhatsappNumber, telHref } from "./url-guard";

export type ResolvedAction =
  | { kind: "href"; href: string; external: boolean }
  | { kind: "chat"; prompt?: string };

export interface ActionContext {
  site: Pick<SiteSpec, "contact" | "chat" | "pages">;
  /** Slug of the page being rendered ("" for home); anchors on this page stay `#id`. */
  pageSlug: string;
  /** Keep `?preview=1` on internal links so the editor iframe stays in preview mode. */
  preview?: boolean;
}

/** Adds `preview=1` to an internal href (keeps any #hash). External and special links pass through. */
export function withPreview(href: string, preview: boolean | undefined): string {
  if (!preview || !href.startsWith("/")) return href;
  const [path, hash] = href.split("#");
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}preview=1${hash ? `#${hash}` : ""}`;
}

export function pageHref(pageSlug: string, preview?: boolean): string {
  return withPreview(pageSlug ? `/${pageSlug}` : "/", preview);
}

export function whatsappHref(number: string, message?: string): string | null {
  const n = safeWhatsappNumber(number);
  if (!n) return null;
  const text = message ? `?text=${encodeURIComponent(message)}` : "";
  return `https://wa.me/${n}${text}`;
}

export function resolveAction(action: Action, ctx: ActionContext): ResolvedAction | null {
  switch (action.kind) {
    case "link": {
      const href = safeHref(action.href);
      if (!href) return null;
      return { kind: "href", href: withPreview(href, ctx.preview), external: isExternalHref(href) };
    }
    case "whatsapp": {
      const href = ctx.site.contact.whatsapp ? whatsappHref(ctx.site.contact.whatsapp, action.message) : null;
      return href ? { kind: "href", href, external: true } : null;
    }
    case "call": {
      const href = telHref(ctx.site.contact.phone);
      return href ? { kind: "href", href, external: false } : null;
    }
    case "anchor": {
      const owner = ctx.site.pages.find((p) => p.sections.some((s) => s.id === action.sectionId));
      if (!owner) return null;
      const href = owner.slug === ctx.pageSlug ? `#${action.sectionId}` : `${owner.slug ? `/${owner.slug}` : "/"}#${action.sectionId}`;
      const safe = safeHref(href);
      return safe ? { kind: "href", href: withPreview(safe, ctx.preview), external: false } : null;
    }
    case "chat":
      return ctx.site.chat.enabled ? { kind: "chat", prompt: action.prompt } : null;
  }
}
