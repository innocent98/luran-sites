"use client";
import type { ReactNode } from "react";
import { openLuranChat } from "./luran";

/**
 * The `chat` action. Opens the Luran widget; if the widget is not available (no credentials
 * configured, script blocked) it falls back to `fallbackHref` (WhatsApp) so a visitor is never
 * stuck on a dead button.
 */
export function ChatButton({
  className,
  prompt,
  fallbackHref,
  ariaLabel,
  children,
}: {
  className?: string;
  prompt?: string;
  fallbackHref?: string;
  ariaLabel?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={className}
      data-action="chat"
      aria-label={ariaLabel}
      onClick={() => {
        if (openLuranChat(prompt)) return;
        if (fallbackHref) window.open(fallbackHref, "_blank", "noopener,noreferrer");
      }}
    >
      {children}
    </button>
  );
}
