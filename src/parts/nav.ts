import { el, fill } from "./dom";
import { navLabel, navMode, navBreakpoint, isCurrentPage } from "./nav-logic";

/**
 * `<luran-nav label breakpoint>`: the site's main menu. The tenant writes plain links inside it:
 *
 *   <luran-nav label="Menu"><a href="/">Home</a><a href="/menu">Menu</a><a href="/contact">Contact</a></luran-nav>
 *
 * Wide screens show the links in a row (the tenant styles `luran-nav a`; the defaults are `:where()` so theirs win). Below
 * `breakpoint` (600 to 1200 px, default 860) the row is hidden and a 44 px hamburger button opens the same links in a native
 * `<dialog>` drawer: the top layer escapes the tenant's `overflow`, `transform` and z-index, and the browser gives the focus trap,
 * Escape and focus return. The drawer's colours come from `--lp-nav-bg` and `--lp-nav-fg` (default: the page's own Canvas colours).
 * Only `<a href>` children are used; anything else inside is dropped. Without JavaScript the links stay a plain row.
 */
export function renderNav(host: HTMLElement, uid: string) {
  const links = Array.from(host.querySelectorAll<HTMLAnchorElement>("a[href]")).slice(0, 12);
  if (!links.length) return fill(host);
  const label = navLabel(host.getAttribute("label"));
  const breakpoint = navBreakpoint(host.getAttribute("breakpoint"));
  const panelId = `${uid}-menu`;

  // The tenant's own anchors stay the desktop row (their classes and attributes are kept as written).
  const row = el("div", { class: "lp-nav-row", role: "navigation", "aria-label": label }, undefined, ...links);
  const bars = el("span", { class: "lp-nav-bars", "aria-hidden": "true" }, undefined, el("span"), el("span"), el("span"));
  const button = el("button", { type: "button", class: "lp-nav-btn", "aria-label": label, "aria-expanded": "false", "aria-controls": panelId, "aria-haspopup": "dialog" }, undefined, bars);

  // The drawer holds copies, so the row can come back unchanged when the screen grows.
  const close = el("button", { type: "button", class: "lp-nav-close", "aria-label": "Close menu" }, "\u00d7");
  const list = el("div", { class: "lp-nav-list", role: "navigation", "aria-label": label }, undefined, ...links.map((a) => a.cloneNode(true) as HTMLAnchorElement));
  const dialog = el("dialog", { class: "lp-nav-dialog", id: panelId, "aria-label": label }, undefined, close, list);

  const path = location.pathname;
  for (const a of [...links, ...Array.from(list.querySelectorAll("a"))]) {
    if (isCurrentPage(a.getAttribute("href"), path)) a.setAttribute("aria-current", "page");
  }

  fill(host, row, button, dialog);

  const open = () => {
    if (typeof dialog.showModal === "function" && !dialog.open) dialog.showModal();
    button.setAttribute("aria-expanded", "true");
  };
  const shut = () => {
    if (dialog.open) dialog.close();
    button.setAttribute("aria-expanded", "false");
  };
  button.addEventListener("click", () => (dialog.open ? shut() : open()));
  close.addEventListener("click", shut);
  dialog.addEventListener("close", () => {
    button.setAttribute("aria-expanded", "false");
    button.focus();
  });
  // A click on the backdrop (the dialog element itself, outside its content box) or on a link closes it.
  dialog.addEventListener("click", (e) => {
    const t = e.target as Element | null;
    if (t === dialog || (t && t.closest("a"))) shut();
  });

  const mq = window.matchMedia(`(max-width: ${breakpoint - 1}px)`);
  const apply = () => {
    host.setAttribute("data-mode", navMode(mq.matches));
    if (!mq.matches) shut();
  };
  apply();
  mq.addEventListener("change", apply);
}
