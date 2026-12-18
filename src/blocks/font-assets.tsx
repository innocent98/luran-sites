import { readFileSync } from "node:fs";
import path from "node:path";
import ReactDOM from "react-dom";
import type { Theme } from "@/spec";
import { FAMILIES, PAIRING_FAMILIES } from "@/theme/font-manifest";

const cssCache = new Map<string, string>();
/** The @font-face file (<2 KB per family) is inlined: no extra render-blocking request before first paint. */
function fontCss(href: string): string {
  let css = cssCache.get(href);
  if (css === undefined) {
    css = readFileSync(path.join(process.cwd(), "public", href), "utf8");
    cssCache.set(href, css);
  }
  return css;
}

/**
 * Self-hosted fonts for the pairings a page needs. A site loads only its own pairing's stylesheet(s); the files are
 * in public/fonts (content-hashed, immutable) and the browser fetches only the unicode-range subsets the text uses.
 * React 19 hoists these <link>s into <head> and de-duplicates them.
 */
export function FontAssets({ fonts }: { fonts: readonly Theme["fonts"][] }) {
  const families = [...new Set(fonts.flatMap((f) => PAIRING_FAMILIES[f]))];
  for (const name of families) {
    for (const href of FAMILIES[name].preload) ReactDOM.preload(href, { as: "font", type: "font/woff2", crossOrigin: "anonymous" });
  }
  return (
    <>
      {families.map((name) => (
        <style key={name} href={FAMILIES[name].css} precedence="fonts">
          {fontCss(FAMILIES[name].css)}
        </style>
      ))}
    </>
  );
}

export const ALL_PAIRINGS = Object.keys(PAIRING_FAMILIES) as Theme["fonts"][];
