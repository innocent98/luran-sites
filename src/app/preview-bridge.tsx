"use client";
/**
 * PREVIEW BRIDGE: the postMessage protocol between a rendered site (`?preview=1`, normally inside
 * an iframe in the editor) and its parent window. Stream C (the editor) builds against this.
 *
 * The site is loaded at  http://<slug>.localhost:3100/<page>?preview=1  (internal links keep the
 * `preview=1` flag). Messages are plain objects with a string `type`. The site only accepts
 * messages whose `event.source === window.parent` and re-validates every spec; the parent should
 * check `event.source === iframe.contentWindow` (the spike uses targetOrigin "*").
 *
 * IFRAME -> PARENT
 *   { type: "luran:ready", slug, pageSlug, sections: [{ id, type }] }
 *       Sent after every load/hydration of the iframe document (including after the iframe
 *       navigates to another page, which reloads it from disk). Parent: reply with the current
 *       in-memory spec via luran:spec so unsaved edits are not lost on navigation.
 *   { type: "luran:select", sectionId, sectionType, pageSlug }
 *       The user clicked a section. The click is swallowed (no link / button / navigation fires).
 *   { type: "luran:spec-applied", rev }
 *       A luran:spec was valid and is now on screen. `rev` echoes the parent's `rev` if given.
 *   { type: "luran:spec-error", issues: [{ path, message }], rev }
 *       A luran:spec failed SiteSpec validation; the previous spec stays on screen.
 *
 * PARENT -> IFRAME
 *   { type: "luran:spec", spec, rev? }
 *       Hot-swap the rendered spec. Validated with the zod SiteSpec; invalid -> ignored and
 *       luran:spec-error is posted back. If the current page slug no longer exists the home page
 *       is shown. `rev` (any number/string) is echoed in the reply.
 *   { type: "luran:highlight", sectionId }
 *       Scroll the section into view and flash an outline (use after an edit). Unknown id: ignored.
 *   { type: "luran:selected", sectionId | null }
 *       Mark a section as the editor's current selection (persistent outline). null clears it.
 *
 * Trust model (spike): messages are only accepted from `window.parent`; set
 * NEXT_PUBLIC_PREVIEW_PARENT_ORIGIN to also pin the parent's origin. Specs are re-validated and
 * rendered as text only, so a hostile parent can change what the preview shows but not run code
 * in it. Before production: gate ?preview=1 behind a signed token and send
 * `Content-Security-Policy: frame-ancestors <editor-origin>` (and 'none' on normal responses).
 *
 * Preview-mode behaviour: sections get a hover outline with a `type · id` label; scroll-reveal
 * animations are off; the Luran chat widget is not injected; header/footer links still navigate
 * (keeping ?preview=1) but section content is inert.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Bound } from "@/api/schema";
import { parseSiteSpec, type SiteSpec } from "@/spec";
import { SiteRenderer } from "@/blocks/site-renderer";

type Issue = { path: string; message: string };

/** Posts to the parent. Targets the embedding origin when the browser tells us it; "*" otherwise. */
function post(message: Record<string, unknown>) {
  if (typeof window === "undefined" || window.parent === window) return;
  let target = "*";
  try {
    const ancestor = window.location.ancestorOrigins?.[0];
    target = ancestor && ancestor !== "null" ? ancestor : document.referrer ? new URL(document.referrer).origin : "*";
  } catch {
    target = "*";
  }
  window.parent.postMessage(message, target);
}

export function PreviewBridge({ initialSpec, pageSlug, bound }: { initialSpec: SiteSpec; pageSlug: string; bound?: Bound }) {
  const [spec, setSpec] = useState<SiteSpec>(initialSpec);
  const [selected, setSelected] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const currentPage = spec.pages.find((p) => p.slug === pageSlug) ?? spec.pages.find((p) => p.slug === "") ?? spec.pages[0];

  useEffect(() => {
    post({
      type: "luran:ready",
      slug: spec.slug,
      pageSlug: currentPage.slug,
      sections: currentPage.sections.map((s) => ({ id: s.id, type: s.type })),
    });
    // Announce once per document load, not on every hot-swap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.source !== window.parent || window.parent === window) return;
      // Optional hard allowlist of the editor origin (set in any shared/hosted environment).
      const allowed = process.env.NEXT_PUBLIC_PREVIEW_PARENT_ORIGIN;
      if (allowed && event.origin !== allowed) return;
      const data = event.data as { type?: unknown; spec?: unknown; rev?: unknown; sectionId?: unknown } | null;
      if (!data || typeof data !== "object" || typeof data.type !== "string") return;

      if (data.type === "luran:spec") {
        const parsed = parseSiteSpec(data.spec);
        if (!parsed.ok) {
          const issues: Issue[] = parsed.errors.slice(0, 20).map((e) => ({ path: e.path || "(root)", message: e.message }));
          post({ type: "luran:spec-error", issues, rev: data.rev });
          return;
        }
        setSpec(parsed.spec);
        post({ type: "luran:spec-applied", rev: data.rev });
      } else if (data.type === "luran:highlight" && typeof data.sectionId === "string") {
        const el = rootRef.current?.querySelector<HTMLElement>(`[data-section-id="${CSS.escape(data.sectionId)}"]`);
        if (!el) return;
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.setAttribute("data-flash", "1");
        window.setTimeout(() => el.removeAttribute("data-flash"), 1400);
      } else if (data.type === "luran:selected") {
        setSelected(typeof data.sectionId === "string" ? data.sectionId : null);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Selection marker lives in the DOM so the CSS (outline) does not need renderer changes.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    root.querySelectorAll("[data-selected]").forEach((n) => n.removeAttribute("data-selected"));
    if (selected) root.querySelector(`[data-section-id="${CSS.escape(selected)}"]`)?.setAttribute("data-selected", "1");
  }, [selected, spec]);

  const onClickCapture = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      const section = target.closest<HTMLElement>("[data-section-id]");
      if (!section) return; // header / footer navigation still works
      e.preventDefault();
      e.stopPropagation();
      post({
        type: "luran:select",
        sectionId: section.dataset.sectionId,
        sectionType: section.dataset.sectionType,
        pageSlug: currentPage.slug,
      });
    },
    [currentPage.slug],
  );

  return (
    <div ref={rootRef} onClickCapture={onClickCapture} style={{ display: "contents" }}>
      <SiteRenderer spec={spec} pageSlug={currentPage.slug} preview bound={bound} />
    </div>
  );
}
