/**
 * Default look of the parts. Every selector is wrapped in `:where()`, which has zero specificity, so any rule in the tenant's
 * own css wins without `!important`. Added as a constructed stylesheet (no <style> element, no markup).
 */
const CSS = `
:where(luran-form,luran-products,luran-reviews,luran-hours,luran-whatsapp,luran-chat,luran-map,luran-checkout,luran-checkout-return,luran-nav){display:block;font:inherit;color:inherit}
:where(luran-checkout){display:inline-block}
:where(luran-whatsapp,luran-chat){display:inline-block}
:where(luran-form form){display:grid;gap:.75rem;max-width:36rem}
:where(luran-form label){display:grid;gap:.25rem;font-size:.9em}
:where(luran-form input,luran-form textarea,luran-form select){font:inherit;padding:.6em .7em;border:1px solid currentColor;border-radius:.4em;background:transparent;color:inherit;width:100%;box-sizing:border-box}
:where(luran-form .lp-hp){position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
:where(luran-form .lp-err){color:#b3261e;font-size:.85em}
:where(luran-form .lp-msg){margin:0}
:where(luran-form button,luran-whatsapp a,luran-chat button,luran-products button,luran-products a.lp-cta,luran-checkout button,luran-checkout a.lp-alt-btn,luran-checkout-return button){font:inherit;cursor:pointer;padding:.65em 1.1em;border:1px solid currentColor;border-radius:.4em;background:transparent;color:inherit;text-decoration:none;display:inline-block}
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

:where(luran-products .lp-note){margin:0;font-size:.85em;min-height:1.2em}
:where(luran-checkout [hidden]){display:none!important}
:where(luran-checkout .lp-cart-count){white-space:pre}
:where(luran-checkout dialog.lp-drawer){box-sizing:border-box;margin:0 0 0 auto;padding:1.25rem;width:min(28rem,100%);max-width:100%;height:100dvh;max-height:100dvh;border:0;overflow-y:auto;background:Canvas;color:CanvasText;font:inherit}
:where(luran-checkout dialog.lp-drawer)::backdrop{background:rgba(0,0,0,.45)}
:where(luran-checkout .lp-drawer-head){display:flex;justify-content:space-between;align-items:center;gap:1rem}
:where(luran-checkout .lp-drawer-head h2){margin:0}
:where(luran-checkout .lp-cart-lines){list-style:none;margin:1rem 0 0;padding:0;display:grid;gap:.9rem}
:where(luran-checkout .lp-cart-line){display:grid;grid-template-columns:1fr auto;gap:.25rem .75rem;align-items:center;padding-bottom:.9rem;border-bottom:1px solid color-mix(in srgb,currentColor 20%,transparent)}
:where(luran-checkout .lp-cart-name){font-weight:600;overflow-wrap:anywhere}
:where(luran-checkout .lp-cart-unit){justify-self:end;font-size:.9em}
:where(luran-checkout .lp-cart-qty){display:inline-flex;align-items:center;gap:.35rem}
:where(luran-checkout .lp-cart-sum){justify-self:end;font-weight:600}
:where(luran-checkout .lp-qty){width:3.5rem;text-align:center;font:inherit;padding:.4em .2em;border:1px solid currentColor;border-radius:.4em;background:transparent;color:inherit;box-sizing:border-box}
:where(luran-checkout .lp-step){padding:.35em .7em;min-width:2.4rem}
:where(luran-checkout .lp-link){font:inherit;background:none;border:0;padding:.3em 0;text-decoration:underline;cursor:pointer;color:inherit;justify-self:start}
:where(luran-checkout .lp-cart-total){margin:1rem 0 .25rem;font-size:1.1em}
:where(luran-checkout .lp-small){font-size:.85em;opacity:.8}
:where(luran-checkout .lp-buyer){display:grid;gap:.75rem;margin-top:1rem}
:where(luran-checkout .lp-buyer label){display:grid;gap:.25rem;font-size:.9em}
:where(luran-checkout .lp-buyer input,luran-checkout .lp-buyer textarea){font:inherit;padding:.6em .7em;border:1px solid currentColor;border-radius:.4em;background:transparent;color:inherit;width:100%;box-sizing:border-box}
:where(luran-checkout .lp-err){color:#b3261e;font-size:.85em}
:where(luran-checkout .lp-pay){font-weight:600}
:where(luran-checkout .lp-pay:disabled){opacity:.55;cursor:not-allowed}
:where(luran-checkout .lp-alt){display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin-top:1rem}
:where(luran-checkout .lp-alt p){margin:0;flex-basis:100%}
:where(luran-checkout .lp-msg){margin:.75rem 0 0;min-height:1.2em}
:where(luran-checkout-return .lp-return){display:grid;gap:.6rem;max-width:36rem}
:where(luran-checkout-return .lp-return p,luran-checkout-return .lp-return h2){margin:0}
:where(luran-checkout-return .lp-return-items){margin:0;padding-left:1.2rem}
:where(luran-checkout-return .lp-return-ref){font-size:.9em;overflow-wrap:anywhere}
:where(luran-nav .lp-nav-row){display:flex;flex-wrap:wrap;align-items:center;gap:.25rem 1.25rem}
:where(luran-nav a){display:inline-flex;align-items:center;min-height:44px;padding:.25rem .35rem;color:inherit;text-decoration:none;font:inherit;overflow-wrap:anywhere}
:where(luran-nav a:hover,luran-nav a[aria-current="page"]){text-decoration:underline;text-underline-offset:.3em}
:where(luran-nav .lp-nav-btn){display:none;align-items:center;justify-content:center;width:44px;height:44px;padding:0;border:1px solid currentColor;border-radius:.4em;background:transparent;color:inherit;cursor:pointer}
:where(luran-nav .lp-nav-bars){display:grid;gap:5px;width:20px}
:where(luran-nav .lp-nav-bars span){display:block;height:2px;background:currentColor;border-radius:2px}
:where(luran-nav[data-mode="mobile"] .lp-nav-row){display:none}
:where(luran-nav[data-mode="mobile"] .lp-nav-btn){display:inline-flex}
:where(luran-nav dialog.lp-nav-dialog){box-sizing:border-box;margin:0 0 0 auto;padding:1rem 1.25rem 2rem;width:min(22rem,100%);max-width:100%;height:100dvh;max-height:100dvh;border:0;overflow-y:auto;background:var(--lp-nav-bg,Canvas);color:var(--lp-nav-fg,CanvasText);font:inherit}
:where(luran-nav dialog.lp-nav-dialog)::backdrop{background:rgba(0,0,0,.45)}
:where(luran-nav .lp-nav-close){display:flex;align-items:center;justify-content:center;width:44px;height:44px;margin:0 0 1rem auto;padding:0;border:1px solid currentColor;border-radius:.4em;background:transparent;color:inherit;font:inherit;font-size:1.6rem;line-height:1;cursor:pointer}
:where(luran-nav .lp-nav-list){display:grid;gap:.25rem}
:where(luran-nav .lp-nav-list a){min-height:48px;padding:.5rem .25rem;font-size:1.15em;border-bottom:1px solid color-mix(in srgb,currentColor 18%,transparent)}
:where(.lp-sample-tag){display:inline-block;margin:0 0 .5rem;padding:.2rem .6rem;border-radius:999px;background:#fff3bf;color:#5c3d00;font:600 .75rem/1.4 system-ui,sans-serif;letter-spacing:.04em;text-transform:uppercase}
[data-luran-sample]{outline:2px dashed #d9a400;outline-offset:4px}
@media (max-width:480px){:where(luran-checkout dialog.lp-drawer){width:100%;padding:1rem}}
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
