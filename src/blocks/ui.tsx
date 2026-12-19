/**
 * Shared render primitives. Everything here is server-compatible and renders text as text:
 * no dangerouslySetInnerHTML anywhere in the renderer, every URL re-checked by the guard.
 */
import type { ReactNode } from "react";
import type { Bound } from "@/api/schema";
import type { Cta, ImageRef, Page, Section, SiteSpec } from "@/spec";
import { resolveAction, type ActionContext } from "./lib/actions";
import { cx } from "./lib/format";
import { imageSrcSet } from "./lib/image-srcset";
import { safeImageSrc } from "./lib/url-guard";
import { ChatButton } from "./client/chat-button";
import { whatsappHref } from "./lib/actions";

export interface Ctx {
  site: SiteSpec;
  page: Page;
  preview: boolean;
  /** Live tenant data (offerings, reviews, hours); EMPTY_BOUND when there is none. */
  bound: Bound;
  /** The site's public host (for "Report this site"); absent in the editor harness. */
  host?: string;
}

export function actionCtx(ctx: Ctx): ActionContext {
  return { site: ctx.site, pageSlug: ctx.page.slug, preview: ctx.preview };
}

/** Section wrapper: stable id for anchors/edit addressing, tone + type hooks for CSS. */
export function SectionShell({
  s,
  className,
  children,
  bare,
}: {
  s: Section;
  className?: string;
  children: ReactNode;
  /** No inner container (full-bleed layouts manage their own width). */
  bare?: boolean;
}) {
  return (
    <section
      id={s.id}
      className={cx("sec", `sec--${s.type}`, className)}
      data-tone={s.tone}
      data-section-id={s.id}
      data-section-type={s.type}
      data-variant={"variant" in s ? s.variant : undefined}
    >
      {bare ? children : <div className="wrap">{children}</div>}
    </section>
  );
}

export function Eyebrow({ children }: { children?: string }) {
  return children ? <p className="eyebrow">{children}</p> : null;
}

/** Long headlines must not be set at poster size: step the type scale down by text length. */
export function sizeTier(text: string, level: 1 | 2): "xl" | "l" | "m" | "s" {
  const n = text.length;
  const [a, b, c] = level === 1 ? [18, 38, 60] : [26, 44, 64];
  return n <= a ? "xl" : n <= b ? "l" : n <= c ? "m" : "s";
}

/** Heading block used by most sections. `level` is 1 only for the hero. */
export function Head({
  eyebrow,
  heading,
  sub,
  level = 2,
  className,
}: {
  eyebrow?: string;
  heading?: string;
  sub?: string;
  level?: 1 | 2;
  className?: string;
}) {
  if (!eyebrow && !heading && !sub) return null;
  const H = level === 1 ? "h1" : "h2";
  return (
    <header className={cx("head", className)}>
      <Eyebrow>{eyebrow}</Eyebrow>
      {heading ? (
        <H className={level === 1 ? "display" : "title"} data-size={sizeTier(heading, level)}>
          {heading}
        </H>
      ) : null}
      {sub ? <p className="lede">{sub}</p> : null}
    </header>
  );
}

/** An image the guard accepts, or nothing. Plain <img> by design (no remotePatterns); resizing CDNs get a srcset (lib/image-srcset.ts). */
export function Img({
  image,
  className,
  eager,
  sizes,
}: {
  image?: Pick<ImageRef, "src" | "alt"> | null;
  className?: string;
  eager?: boolean;
  sizes?: string;
}) {
  const src = image ? safeImageSrc(image.src) : null;
  if (!image || !src) return null;
  const srcSet = imageSrcSet(src);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className={cx("img", className)}
      src={src}
      alt={image.alt}
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : undefined}
      decoding="async"
      srcSet={srcSet}
      sizes={srcSet ? (sizes ?? "100vw") : undefined}
    />
  );
}

/** A CTA button / link. Renders nothing when the action cannot be honoured (no dead buttons). */
export function Btn({
  cta,
  ctx,
  kind = "primary",
  className,
  icon,
}: {
  cta?: Cta;
  ctx: Ctx;
  kind?: "primary" | "secondary";
  className?: string;
  icon?: ReactNode;
}) {
  if (!cta) return null;
  return <ActionBtn label={cta.label} action={cta.action} ctx={ctx} kind={kind} className={className} icon={icon} />;
}

export function ActionBtn({
  label,
  action,
  ctx,
  kind = "primary",
  className,
  icon,
  ariaLabel,
}: {
  label: string;
  action: Cta["action"];
  ctx: Ctx;
  kind?: "primary" | "secondary" | "ghost";
  className?: string;
  icon?: ReactNode;
  /** When several buttons share a label ("Book"), say which one. */
  ariaLabel?: string;
}) {
  const resolved = resolveAction(action, actionCtx(ctx));
  if (!resolved) return null;
  const cls = cx("btn", `btn--${kind}`, className);
  const inner = (
    <>
      {icon}
      <span>{label}</span>
    </>
  );
  if (resolved.kind === "chat") {
    const wa = ctx.site.contact.whatsapp
      ? whatsappHref(ctx.site.contact.whatsapp, resolved.prompt) ?? undefined
      : undefined;
    return (
      <ChatButton className={cls} prompt={resolved.prompt} fallbackHref={wa} ariaLabel={ariaLabel}>
        {inner}
      </ChatButton>
    );
  }
  return (
    <a
      className={cls}
      href={resolved.href}
      aria-label={ariaLabel}
      {...(resolved.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {inner}
    </a>
  );
}

/** Decorative stand-in when a section has no image: pure CSS shapes tinted by the palette. */
export function Art({ className }: { className?: string }) {
  return (
    <div className={cx("art", className)} aria-hidden="true">
      <span className="art__a" />
      <span className="art__b" />
      <span className="art__c" />
    </div>
  );
}
