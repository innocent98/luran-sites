/** Minimal stroke glyphs for social networks (lucide dropped brand icons). Decorative: callers label the link. */
import type { ReactNode } from "react";

type Network = "instagram" | "facebook" | "x" | "tiktok" | "youtube" | "linkedin";

const GLYPHS: Record<Network, ReactNode> = {
  instagram: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.2" cy="6.8" r="0.6" fill="currentColor" />
    </>
  ),
  facebook: <path d="M14 8.5h2.5V5H14a3.5 3.5 0 0 0-3.5 3.5V11H8v3.5h2.5V21H14v-6.5h2.4l.6-3.5H14V8.8c0-.2.1-.3.3-.3z" />,
  x: <path d="M4.5 4.5l15 15M19.5 4.5l-15 15" />,
  tiktok: <path d="M14 4v10.2a3.2 3.2 0 1 1-3.2-3.2M14 4c.3 2.3 1.8 3.8 4.2 4" />,
  youtube: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="4" />
      <path d="M10.5 9.5v5l4.2-2.5z" fill="currentColor" />
    </>
  ),
  linkedin: (
    <>
      <path d="M6.5 10v8M6.5 6.6v.2M10.5 18v-8M10.5 13a3 3 0 0 1 6 0v5" />
    </>
  ),
};

export function SocialIcon({ network, size = 18 }: { network: Network; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {GLYPHS[network]}
    </svg>
  );
}
