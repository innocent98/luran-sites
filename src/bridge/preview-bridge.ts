/**
 * PREVIEW BRIDGE for bundle sites: the postMessage protocol between a signed preview (the page inside the dashboard's iframe) and
 * the dashboard. Loaded by `<script src="/_luran/preview-bridge.js">` ONLY in a preview document; a published page carries no
 * bridge and the public asset path does not serve the file.
 *
 *   page -> dashboard   { type: "luran:ready",  page, sections: [id, ...] }        once per load
 *                       { type: "luran:select", page, id, rect: {x,y,width,height} }   a click inside [data-luran-section]
 *                       { type: "luran:refreshed", id } | { type: "luran:refresh-error", id }
 *   dashboard -> page   { type: "luran:refresh", id }   re-read this page from the server and swap that one section
 *                       { type: "luran:mode", mode: "select" | "browse" }   what a click does (default "select"); "browse" leaves every
 *                                                          click alone, so links work and the customer can move around the site like a visitor
 *
 * A page the customer reaches by following a link is a new document: it sends `luran:ready` again (with its own `page`), and the
 * dashboard answers with the mode, since a new document starts in "select".
 *
 * `page` is the bundle page path ("/", "/shop"). `rect` is the section's box in the iframe's viewport.
 * Trust: messages go to ONE origin, the embedding window's (`location.ancestorOrigins[0]`, which the preview CSP's
 * frame-ancestors already limits to the dashboard); where the browser has no ancestorOrigins the origin is learned from the first
 * message of `window.parent`. Never "*". Incoming messages must come from `window.parent` AND that origin.
 */
const SECTION_ID = /^[a-z][a-z0-9-]{1,40}$/;
const SECTION = "[data-luran-section]";

let parentOrigin: string | null = null;
try {
  const a = location.ancestorOrigins?.[0];
  if (a && a !== "null") parentOrigin = a;
} catch {
  /* no ancestorOrigins here */
}
const framed = window.parent !== window;
let mode: "select" | "browse" = "select";

const page = () => (location.pathname.replace(/\/+$/, "") || "/").toLowerCase();
function send(message: Record<string, unknown>) {
  if (framed && parentOrigin) window.parent.postMessage(message, parentOrigin);
}
const sectionIds = () => Array.from(document.querySelectorAll<HTMLElement>(SECTION)).map((s) => s.dataset.luranSection ?? "");
const find = (id: string) => (SECTION_ID.test(id) || id === "not-found" ? document.querySelector<HTMLElement>(`[data-luran-section="${CSS.escape(id)}"]`) : null);

/** Internal links keep the preview flag, so a page reached some other way (the address bar, the dashboard's page switcher) is a preview too. */
function keepPreview(root: ParentNode) {
  for (const a of Array.from(root.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
    try {
      const u = new URL(a.getAttribute("href") ?? "", location.href);
      if (u.origin !== location.origin || u.pathname.startsWith("/_luran/")) continue;
      u.searchParams.set("preview", "1");
      a.setAttribute("href", u.pathname + u.search + u.hash);
    } catch {
      /* not a URL */
    }
  }
}

try {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`html:not([data-luran-mode="browse"]) ${SECTION}:hover{outline:2px solid #3b82f6;outline-offset:-2px;cursor:pointer}`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
} catch {
  /* no constructed stylesheets: no hover outline */
}

/**
 * The section the pointer is really over. The element that was hit may sit inside a section's markup and still lie outside that
 * section's own box (a fixed or absolutely placed layer: a menu panel, a veil, a badge). Taking the nearest ancestor then would
 * report the layout header for a click on a section below it, so a section counts only if its box holds the point; otherwise the
 * elements under the point are walked, front to back, for the first section that does.
 */
function sectionAt(e: MouseEvent, target: Element | null): HTMLElement | null {
  const direct = target?.closest<HTMLElement>(SECTION) ?? null;
  // A click made with the keyboard (Enter on a link) has no pointer position: the element that has the focus is the answer.
  if (e.detail === 0 && e.clientX === 0 && e.clientY === 0) return direct;
  const holds = (s: HTMLElement) => {
    const r = s.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  };
  if (direct && holds(direct)) return direct;
  for (const n of document.elementsFromPoint(e.clientX, e.clientY)) {
    const s = n.closest<HTMLElement>(SECTION);
    if (s && holds(s)) return s;
  }
  return direct;
}

// Capture phase: in "select" mode the click is swallowed (no link or button inside a section fires while editing) and reported.
// In "browse" mode nothing is intercepted: links work (internal ones keep ?preview=1) and the dashboard follows the page.
document.addEventListener(
  "click",
  (e) => {
    if (mode === "browse") return;
    const target = e.target instanceof Element ? e.target : null;
    const section = sectionAt(e, target);
    if (!section) return; // outside every section (nothing today): the click is left alone
    e.preventDefault();
    e.stopPropagation();
    const r = section.getBoundingClientRect();
    send({ type: "luran:select", page: page(), id: section.dataset.luranSection ?? "", rect: { x: r.x, y: r.y, width: r.width, height: r.height } });
  },
  true,
);

async function refresh(id: string) {
  const current = find(id);
  if (!current) return send({ type: "luran:refresh-error", id });
  try {
    const res = await fetch(location.pathname + location.search, { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) throw new Error("status");
    // The fetched document is our own origin's answer to the same signed preview; nothing in it runs (a parsed document has no scripts executed).
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    const fresh = doc.querySelector<HTMLElement>(`[data-luran-section="${CSS.escape(id)}"]`);
    if (!fresh) throw new Error("gone");
    const newCss = doc.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href^="/_luran/site."]')?.getAttribute("href");
    const css = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href^="/_luran/site."]');
    if (css && newCss && css.getAttribute("href") !== newCss) css.setAttribute("href", newCss);
    const adopted = document.importNode(fresh, true);
    keepPreview(adopted);
    current.replaceWith(adopted);
    send({ type: "luran:refreshed", id });
  } catch {
    send({ type: "luran:refresh-error", id });
  }
}

window.addEventListener("message", (e) => {
  if (!framed || e.source !== window.parent) return;
  if (parentOrigin === null) parentOrigin = e.origin;
  else if (e.origin !== parentOrigin) return;
  const d = e.data as { type?: unknown; id?: unknown; mode?: unknown } | null;
  if (d && d.type === "luran:refresh" && typeof d.id === "string") void refresh(d.id);
  else if (d && d.type === "luran:mode" && (d.mode === "select" || d.mode === "browse")) {
    mode = d.mode;
    document.documentElement.dataset.luranMode = mode;
  }
});

keepPreview(document);
send({ type: "luran:ready", page: page(), sections: sectionIds() });
