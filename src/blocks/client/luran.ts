/**
 * Thin, typed wrapper around the Luran widget global (luran-widget `Luran.*`).
 * Public API of the widget: init, open, close, toggle, destroy, isOpen, isInitialized.
 * `open({prompt})` asks the widget to hand the chat app ONE first visitor message ({type:"luran:prefill", prompt}), for a new
 * conversation only and at most once (the vendored public/luran-widget.js carries that patch; the chat app must act on the message).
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
