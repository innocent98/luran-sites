/**
 * Theme tokens: turns `spec.theme` into CSS custom properties on the site wrapper.
 * Blocks never read raw palette values; they only use these variables (and `data-*` attributes
 * for the style family / motion / density), so a theme edit restyles the whole site.
 *
 * Per-tone variables (`--t-<tone>-*`) are pre-computed here so every section tone has a readable
 * foreground, muted text, hairline colour and accent no matter what palette the AI picked.
 */
import type { CSSProperties } from "react";
import type { Theme } from "@/spec";
import { PAIRINGS } from "./pairings";
import { contrast, ensureContrast, mix, readableOn } from "./color";

const RADIUS_PX = { none: 0, sm: 4, md: 10, lg: 18, full: 28 } as const;
const SECTION_Y = { compact: 64, comfortable: 96, spacious: 136 } as const;

type Vars = Record<string, string>;

function toneVars(name: string, bg: string, fg: string, accent: string, primary: string): Vars {
  const text = contrast(fg, bg) >= 4.5 ? fg : readableOn(bg);
  // 5.2 rather than the 4.5 minimum: families lay translucent tints over the tone background (stat tiles,
  // CTA boxes), which costs a few tenths of contrast; the headroom keeps the label at AA on top of them.
  const muted = ensureContrast(mix(text, bg, 0.34), bg, 5.2);
  const line = mix(text, bg, 0.82);
  const acc = ensureContrast(accent, bg, 5.2);
  // Primary button: the brand colour where it reads, otherwise flip to the text colour.
  const btnBg = contrast(primary, bg) >= 2.4 ? primary : text;
  return {
    [`--t-${name}-bg`]: bg,
    [`--t-${name}-fg`]: text,
    [`--t-${name}-muted`]: muted,
    [`--t-${name}-line`]: line,
    [`--t-${name}-accent`]: acc,
    [`--t-${name}-btn`]: btnBg,
    [`--t-${name}-on-btn`]: readableOn(btnBg),
  };
}

export function themeStyle(theme: Theme): CSSProperties {
  const p = theme.palette;
  const f = PAIRINGS[theme.fonts];
  const r = RADIUS_PX[theme.radius];
  // "inverted" flips the page: dark ink as background, page colour as text.
  const inverted = readableOn(p.text) === "#ffffff" ? p.text : mix(p.text, "#000000", 0.2);

  const vars: Vars = {
    "--c-primary": p.primary,
    "--c-accent": p.accent,
    "--c-bg": p.background,
    "--c-surface": p.surface,
    "--c-text": p.text,
    "--c-muted": p.muted,
    "--c-on-primary": readableOn(p.primary),
    "--c-on-accent": readableOn(p.accent),
    "--c-primary-soft": mix(p.background, p.primary, 0.1),
    "--c-accent-soft": mix(p.background, p.accent, 0.18),
    "--font-display": f.display,
    "--font-body": f.body,
    "--font-label": f.label,
    "--r-base": `${r}px`,
    "--r-sm": `${Math.round(r * 0.5)}px`,
    "--r-md": `${r}px`,
    "--r-lg": `${Math.round(r * 1.6)}px`,
    "--r-xl": `${Math.round(r * 2.4)}px`,
    "--sec-y": `${SECTION_Y[theme.density]}px`,
    ...toneVars("default", p.background, p.text, p.accent, p.primary),
    ...toneVars("surface", p.surface, p.text, p.accent, p.primary),
    ...toneVars("primary", p.primary, readableOn(p.primary), p.accent, p.primary),
    ...toneVars("inverted", inverted, p.background, p.accent, p.primary),
  };
  // On a primary-coloured band the button must stand apart from the band, so flip it.
  vars["--t-primary-btn"] = vars["--t-primary-fg"];
  vars["--t-primary-on-btn"] = readableOn(vars["--t-primary-fg"]);
  vars["--t-inverted-btn"] = contrast(p.primary, inverted) >= 2.4 ? p.primary : vars["--t-inverted-fg"];
  vars["--t-inverted-on-btn"] = readableOn(vars["--t-inverted-btn"]);
  return vars as CSSProperties;
}
