/**
 * Default look of the parts. Every selector is wrapped in `:where()`, which has zero specificity, so any rule in the tenant's
 * own css wins without `!important`. Added as a constructed stylesheet (no <style> element, no markup).
 */
const CSS = `
:where(luran-form,luran-products,luran-reviews,luran-hours,luran-whatsapp,luran-chat,luran-map,luran-checkout){display:block;font:inherit;color:inherit}
:where(luran-whatsapp,luran-chat){display:inline-block}
:where(luran-form form){display:grid;gap:.75rem;max-width:36rem}
:where(luran-form label){display:grid;gap:.25rem;font-size:.9em}
:where(luran-form input,luran-form textarea,luran-form select){font:inherit;padding:.6em .7em;border:1px solid currentColor;border-radius:.4em;background:transparent;color:inherit;width:100%;box-sizing:border-box}
:where(luran-form .lp-hp){position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
:where(luran-form .lp-err){color:#b3261e;font-size:.85em}
:where(luran-form .lp-msg){margin:0}
:where(luran-form button,luran-whatsapp a,luran-chat button,luran-products button,luran-products a.lp-cta){font:inherit;cursor:pointer;padding:.65em 1.1em;border:1px solid currentColor;border-radius:.4em;background:transparent;color:inherit;text-decoration:none;display:inline-block}
:where(luran-products .lp-list){display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));margin:0;padding:0;list-style:none}
:where(luran-products[data-layout="list"] .lp-list){grid-template-columns:1fr}
:where(luran-products[data-layout="carousel"] .lp-list){grid-auto-flow:column;grid-auto-columns:minmax(14rem,16rem);grid-template-columns:none;overflow-x:auto;scroll-snap-type:x mandatory}
:where(luran-products[data-layout="carousel"] .lp-item){scroll-snap-align:start}
:where(luran-products img,luran-reviews img){max-width:100%;height:auto;display:block}
:where(luran-products .lp-item,luran-reviews .lp-item){display:grid;gap:.4rem;align-content:start}
:where(luran-products .lp-item h3,luran-reviews .lp-item p){margin:0}
:where(luran-reviews .lp-list){display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(16rem,1fr));margin:0;padding:0;list-style:none}
:where(luran-hours dl){display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1.5rem;margin:0}
:where(luran-hours dd){margin:0}
:where(luran-map iframe){width:100%;height:22rem;border:0}
`;

let done = false;
export function injectStyles() {
  if (done) return;
  done = true;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch {
    /* an old browser without constructed stylesheets: the parts are unstyled, never broken */
  }
}
