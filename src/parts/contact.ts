import { getData } from "./data";
import { clip } from "./logic";

/** The tenant's WhatsApp number from the public contact data; null when there is none. */
export async function whatsappNumber(): Promise<string | null> {
  const c = await getData<{ whatsapp: string | null }>("contact");
  return typeof c?.whatsapp === "string" ? c.whatsapp : null;
}

/**
 * Open the Luran chat widget with a first message. `Luran.open({prompt})` is defined by the widget (T7). When the widget is not on
 * this page, returns false and the caller falls back (to WhatsApp).
 */
export function openChat(prompt: string): boolean {
  const L = (window as unknown as { Luran?: { open?: (o: { prompt?: string }) => void } }).Luran;
  if (typeof L?.open !== "function") return false;
  try {
    L.open({ prompt: clip(prompt, 300) });
    return true;
  } catch {
    return false;
  }
}
