/**
 * Google Fonts for bundle sites. A bundle has no font field and its css may not `@import`, so the renderer reads the
 * families the css names (font-family, font shorthand and custom properties), keeps the ones on this allow-list and
 * emits ONE `<link>` to fonts.googleapis.com. Anything else in the css falls back to the generic family after it.
 * The weights are per family because css2 answers 400 for a weight a family does not have.
 */
export const FONT_WEIGHTS: Record<string, string> = {
  Anton: "400",
  Archivo: "400;500;600;700",
  "Bebas Neue": "400",
  "Bodoni Moda": "400;500;600;700",
  Cabin: "400;500;600;700",
  Caveat: "400;600;700",
  "Cormorant Garamond": "400;500;600;700",
  "DM Sans": "400;500;700",
  "DM Serif Display": "400",
  "Dancing Script": "400;600;700",
  Figtree: "400;500;600;700",
  Fraunces: "400;500;600;700",
  Fredoka: "400;500;600;700",
  "IBM Plex Sans": "400;500;600;700",
  "Instrument Sans": "400;500;600;700",
  "Instrument Serif": "400",
  Inter: "400;500;600;700",
  "Inter Tight": "400;500;600;700",
  "JetBrains Mono": "400;500;700",
  Jost: "400;500;600;700",
  Karla: "400;500;600;700",
  Lato: "400;700",
  "Libre Baskerville": "400;700",
  "Libre Franklin": "400;500;600;700",
  Lora: "400;500;600;700",
  Manrope: "400;500;600;700",
  Merriweather: "400;700",
  Montserrat: "400;500;600;700",
  Mulish: "400;500;600;700",
  Nunito: "400;500;600;700",
  "Open Sans": "400;500;600;700",
  Oswald: "400;500;600;700",
  Outfit: "400;500;600;700",
  Pacifico: "400",
  "Playfair Display": "400;500;600;700",
  "Plus Jakarta Sans": "400;500;600;700",
  Poppins: "400;500;600;700",
  Quicksand: "400;500;600;700",
  Raleway: "400;500;600;700",
  Roboto: "400;500;700",
  "Roboto Slab": "400;500;600;700",
  Rubik: "400;500;600;700",
  "Source Sans 3": "400;500;600;700",
  "Source Serif 4": "400;500;600;700",
  "Space Grotesk": "400;500;600;700",
  "Space Mono": "400;700",
  Syne: "400;500;600;700",
  "Work Sans": "400;500;600;700",
};

const BY_LOWER = new Map(Object.keys(FONT_WEIGHTS).map((f) => [f.toLowerCase(), f]));
const MAX_FAMILIES = 6;

/** Families named in a declaration value: quoted names and bare comma-separated names. */
function namesIn(value: string): string[] {
  const out: string[] = [];
  for (const m of value.matchAll(/"([^"]{1,60})"|'([^']{1,60})'/g)) out.push((m[1] ?? m[2]).trim());
  const bare = value.replace(/"[^"]*"|'[^']*'/g, ",");
  for (const part of bare.split(",")) {
    const t = part.trim().replace(/!important$/i, "").trim();
    if (/^[A-Za-z][A-Za-z0-9 ]{1,40}$/.test(t)) out.push(t);
  }
  return out;
}

/** The allow-listed families a stylesheet asks for, in first-use order. */
export function fontFamiliesIn(css: string): string[] {
  const found: string[] = [];
  for (const m of css.matchAll(/(?:font-family|font|--[A-Za-z0-9_-]+)\s*:\s*([^;}]+)/g)) {
    for (const n of namesIn(m[1])) {
      const canon = BY_LOWER.get(n.toLowerCase());
      if (canon && !found.includes(canon)) found.push(canon);
    }
  }
  return found.slice(0, MAX_FAMILIES);
}

/** One css2 URL on fonts.googleapis.com, or null when the css names no allow-listed family. */
export function googleFontsHref(css: string): string | null {
  const fams = fontFamiliesIn(css).sort();
  if (!fams.length) return null;
  const q = fams.map((f) => `family=${f.replace(/ /g, "+")}:wght@${FONT_WEIGHTS[f]}`).join("&");
  return `https://fonts.googleapis.com/css2?${q}&display=swap`;
}
