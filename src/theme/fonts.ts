/**
 * The six font pairings in `theme.fonts`, mapped to real Google fonts via next/font.
 * Every family is loaded as a CSS variable class (self-hosted by Next, no runtime Google request);
 * the browser only downloads the files a site actually uses, because @font-face is lazy.
 *
 *   display = headings, label = eyebrows/prices/nav, body = running text
 */
import {
  Archivo,
  DM_Sans,
  Fredoka,
  IBM_Plex_Sans,
  Instrument_Sans,
  Instrument_Serif,
  JetBrains_Mono,
  Nunito,
  Playfair_Display,
  Plus_Jakarta_Sans,
  Source_Serif_4,
  Work_Sans,
} from "next/font/google";
import type { Theme } from "@/spec";

const instrumentSerif = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--ff-instrument-serif", display: "swap" });
const instrumentSans = Instrument_Sans({ subsets: ["latin"], variable: "--ff-instrument-sans", display: "swap" });
const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--ff-jakarta", display: "swap" });
const dmSans = DM_Sans({ subsets: ["latin"], variable: "--ff-dm-sans", display: "swap" });
const fredoka = Fredoka({ subsets: ["latin"], variable: "--ff-fredoka", display: "swap" });
const nunito = Nunito({ subsets: ["latin"], variable: "--ff-nunito", display: "swap" });
const archivo = Archivo({ subsets: ["latin"], axes: ["wdth"], variable: "--ff-archivo", display: "swap" });
const workSans = Work_Sans({ subsets: ["latin"], variable: "--ff-work-sans", display: "swap" });
const playfair = Playfair_Display({ subsets: ["latin"], variable: "--ff-playfair", display: "swap" });
const sourceSerif = Source_Serif_4({ subsets: ["latin"], variable: "--ff-source-serif", display: "swap" });
const jetbrains = JetBrains_Mono({ subsets: ["latin"], variable: "--ff-jetbrains", display: "swap" });
const plexSans = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--ff-plex-sans", display: "swap" });

/** All font-variable classes; put on the site wrapper so every `var(--ff-*)` resolves. */
export const fontVariableClasses = [
  instrumentSerif, instrumentSans, jakarta, dmSans, fredoka, nunito, archivo, workSans, playfair, sourceSerif, jetbrains, plexSans,
]
  .map((f) => f.variable)
  .join(" ");

type Pairing = { display: string; body: string; label: string };

const SERIF_FALLBACK = 'Georgia, "Times New Roman", serif';
const SANS_FALLBACK = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO_FALLBACK = 'ui-monospace, "SF Mono", Menlo, monospace';

export const PAIRINGS: Record<Theme["fonts"], Pairing> = {
  "editorial-serif": {
    display: `var(--ff-instrument-serif), ${SERIF_FALLBACK}`,
    body: `var(--ff-instrument-sans), ${SANS_FALLBACK}`,
    label: `var(--ff-instrument-sans), ${SANS_FALLBACK}`,
  },
  "modern-sans": {
    display: `var(--ff-jakarta), ${SANS_FALLBACK}`,
    body: `var(--ff-dm-sans), ${SANS_FALLBACK}`,
    label: `var(--ff-jakarta), ${SANS_FALLBACK}`,
  },
  "friendly-rounded": {
    display: `var(--ff-fredoka), ${SANS_FALLBACK}`,
    body: `var(--ff-nunito), ${SANS_FALLBACK}`,
    label: `var(--ff-nunito), ${SANS_FALLBACK}`,
  },
  "bold-grotesk": {
    display: `var(--ff-archivo), ${SANS_FALLBACK}`,
    body: `var(--ff-work-sans), ${SANS_FALLBACK}`,
    label: `var(--ff-archivo), ${SANS_FALLBACK}`,
  },
  "classic-serif": {
    display: `var(--ff-playfair), ${SERIF_FALLBACK}`,
    body: `var(--ff-source-serif), ${SERIF_FALLBACK}`,
    label: `var(--ff-source-serif), ${SERIF_FALLBACK}`,
  },
  "tech-mono": {
    display: `var(--ff-jetbrains), ${MONO_FALLBACK}`,
    body: `var(--ff-plex-sans), ${SANS_FALLBACK}`,
    label: `var(--ff-jetbrains), ${MONO_FALLBACK}`,
  },
};
