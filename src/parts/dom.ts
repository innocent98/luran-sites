/**
 * The only way the parts runtime puts anything on the page. Elements are created with createElement, text goes in through
 * `textContent`, attributes through `setAttribute` from a short allow-list. There is no markup parsing anywhere in this folder
 * (a test greps the sources for the APIs that parse it), so text from the API or from a visitor can never become markup.
 */
const ATTRS = new Set(["class", "type", "name", "id", "for", "href", "src", "alt", "rel", "target", "role", "placeholder", "autocomplete", "tabindex", "aria-label", "aria-live", "aria-hidden", "aria-invalid", "aria-describedby", "aria-busy", "required", "disabled", "loading", "min", "max", "maxlength", "title", "value", "hidden", "data-state", "data-id", "data-layout", "referrerpolicy", "width", "height", "inputmode", "novalidate", "rows", "step", "aria-expanded", "aria-haspopup", "aria-modal", "aria-labelledby", "aria-controls", "aria-atomic"]);

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean | undefined> = {}, text?: string, ...kids: (Node | null | undefined)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false || !ATTRS.has(k)) continue; // anything off the list (an on* handler, style, srcdoc) is dropped
    node.setAttribute(k, v === true ? "" : v);
  }
  if (text !== undefined) node.textContent = text;
  for (const k of kids) if (k) node.append(k);
  return node;
}

/** Replace what an element shows. `replaceChildren` takes nodes only, never a string of markup. */
export const fill = (host: Element, ...kids: (Node | null)[]) => host.replaceChildren(...kids.filter((k): k is Node => k !== null));

/** Only https links the part built itself go through here; anything else is dropped to "#"-less nothing. */
export const isHttps = (u: string) => /^https:\/\//i.test(u);

/** Is the page a signed preview of a draft (the bridge script is on the page)? Nothing is sent from a preview. */
export const inPreview = () => document.querySelector('script[src="/_luran/preview-bridge.js"]') !== null;
