/**
 * Thin, typed wrapper around the Luran widget global (luran-widget `Luran.*`).
 * Public API of the widget: init, open, close, toggle, destroy, isOpen, isInitialized.
 * It has NO API for a first message, so `prompt` is passed along (a newer widget can pick it
 * up) but is not delivered by the current build: see docs/spike/a-renderer.md.
 */
export interface LuranGlobal {
  init(options: Record<string, unknown>): void;
  open(options?: { prompt?: string }): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  isInitialized(): boolean;
}

declare global {
  interface Window {
    Luran?: LuranGlobal;
  }
}

export function isLuranReady(): boolean {
  return typeof window !== "undefined" && !!window.Luran?.isInitialized?.();
}

/** Opens the chat. Returns false when the widget is not up (no credentials, script blocked, offline). */
export function openLuranChat(prompt?: string): boolean {
  if (!isLuranReady()) return false;
  try {
    window.Luran!.open(prompt ? { prompt } : undefined);
    return true;
  } catch {
    return false;
  }
}
