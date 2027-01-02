/**
 * The ONLY HTML shell of the secure address, and its stylesheet. Server-rendered, no script, no inline style (the CSP allows
 * neither), so the shop's colour and font live in a stylesheet served by this host as `/_luran/secure.<hash>.css`.
 *
 * `body` is markup written by Luran's own page code, which must pass every value through `esc`.
 *
 * Classes a page may use: `.card`, `.field` (a label and its control), `.button`, `.lines` (a table) with `.total`, `.error`,
 * `.notice`, `.muted`.
 */
import { esc, hashText } from "@/bundle/assemble";
import { COLOR, DEFAULT_COLOR, FONT, type ShopTheme } from "./theme";

export { esc };

const SYSTEM = 'system-ui,-apple-system,"Segoe UI",sans-serif';

export function secureCss(theme: ShopTheme): string {
  // Checked again here: this is text in a stylesheet, where escaping does not help.
  const color = COLOR.test(theme.color) ? theme.color : DEFAULT_COLOR;
  const onColor = COLOR.test(theme.onColor) ? theme.onColor : "#ffffff";
  const font = theme.fontFamily && FONT.test(theme.fontFamily) ? `"${theme.fontFamily}",${SYSTEM}` : SYSTEM;
  return `:root{--brand:${color};--on-brand:${onColor};--font:${font}}
*{box-sizing:border-box}
body{margin:0;font:16px/1.5 var(--font);color:#1b1c1f;background:#f7f7f5}
a{color:inherit}
.head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px;background:var(--brand);color:var(--on-brand)}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:1.15rem;text-decoration:none}
.logo{display:block;max-height:40px;max-width:160px}
.head nav{display:flex;flex-wrap:wrap;gap:16px}
main{max-width:36rem;margin:0 auto;padding:28px 20px 56px}
h1{font-size:1.6rem;line-height:1.2;margin:0 0 20px}
.card{background:#fff;border:1px solid #e3e2de;border-radius:12px;padding:16px;margin:0 0 20px}
.field{display:block;margin:0 0 14px}
.field span{display:block;font-weight:600;margin:0 0 4px}
input,textarea,select{width:100%;font:inherit;color:inherit;background:#fff;border:1px solid #b9b8b2;border-radius:8px;padding:11px 12px}
textarea{min-height:5rem}
input[aria-invalid="true"],textarea[aria-invalid="true"]{border-color:#b42318}
:focus-visible{outline:3px solid #1d4ed8;outline-offset:2px}
input[type="radio"],input[type="checkbox"]{width:auto;margin:0;padding:0;flex:none}
input[readonly]{background:#f1f0ec}
h2{font-size:1.2rem;margin:32px 0 12px}
h3{font-size:1.05rem;margin:0 0 4px}
fieldset{border:0;margin:0 0 14px;padding:0}
legend{font-weight:600;margin:0 0 4px;padding:0}
.choice{display:flex;align-items:center;gap:10px;padding:8px 0}
.choice span:last-child:not(:first-of-type){margin-left:auto;white-space:nowrap}
.button.second{background:#fff;color:inherit;margin:0 0 20px}
.button{display:inline-block;width:100%;font:inherit;font-weight:700;text-align:center;text-decoration:none;cursor:pointer;background:var(--brand);color:var(--on-brand);border:0;border-radius:8px;box-shadow:0 0 0 1px rgba(0,0,0,.2);padding:13px 16px}
.lines{width:100%;border-collapse:collapse}
.lines td,.lines th{text-align:left;padding:6px 0;border-bottom:1px solid #ecebe7;vertical-align:top}
.lines td:last-child,.lines th:last-child{text-align:right;white-space:nowrap;padding-left:12px}
.total{font-weight:700}
.error{color:#b42318}
.notice{border-left:4px solid var(--brand);background:#fff;padding:12px 14px;margin:0 0 20px}
.muted{opacity:.75;font-size:.9rem}
`;
}

/** `secure.<hash>.css`: the name changes when the content does. */
export const secureCssFile = (theme: ShopTheme): string => `secure.${hashText(secureCss(theme))}.css`;

/** `refresh`: ask the browser to load `url` after `seconds` (there is no script to do it). */
export function securePage(theme: ShopTheme, page: { title: string; body: string; refresh?: { seconds: number; url: string } }): string {
  const head = [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<meta name="robots" content="noindex">`,
    ...(page.refresh ? [`<meta http-equiv="refresh" content="${Math.trunc(page.refresh.seconds)};url=${esc(page.refresh.url)}">`] : []),
    `<title>${esc(page.title)} | ${esc(theme.name)}</title>`,
    ...(theme.fontsHref ? [`<link rel="stylesheet" href="${esc(theme.fontsHref)}">`] : []),
    `<link rel="stylesheet" href="/_luran/${secureCssFile(theme)}">`,
  ];
  const logo = theme.logoUrl ? `<img class="logo" src="${esc(theme.logoUrl)}" alt="">` : "";
  const links = theme.links.map((l) => `<a href="${esc(l.href)}">${esc(l.label)}</a>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
${head.join("\n")}
</head>
<body>
<header class="head"><a class="brand" href="${esc(theme.home)}">${logo}<span>${esc(theme.name)}</span></a>${links ? `<nav>${links}</nav>` : ""}</header>
<main>
${page.body}
</main>
</body>
</html>
`;
}
