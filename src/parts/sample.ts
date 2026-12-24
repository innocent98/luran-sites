import { inPreview } from "./dom";

/**
 * Sample content (stream Q3): the builder may draw an example, for instance a testimonial, so the page looks finished while the
 * owner has no real one yet. Such an element carries `data-luran-sample`. The backend refuses to publish a site that still has
 * one, so a visitor never sees this; in the editor's preview each one gets a visible "Sample - replace before publishing" tag
 * (and a dashed outline from the stylesheet) so nobody mistakes it for real content.
 */
export function markSamples() {
  if (!inPreview()) return;
  const run = () => {
    for (const node of Array.from(document.querySelectorAll("[data-luran-sample]"))) {
      if (node.querySelector(":scope > .lp-sample-tag")) continue;
      const tag = document.createElement("span");
      tag.className = "lp-sample-tag";
      tag.textContent = "Sample: replace before publishing";
      node.prepend(tag);
    }
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run, { once: true });
  else run();
}
