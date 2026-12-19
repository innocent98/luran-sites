/**
 * Timing rules for the signed `startedAt` (src/api/started-at.ts). Pure, so they are testable without a browser.
 *
 * The API drops an entry whose form was shown under 2 seconds ago, and one whose signed time is older than 24 hours.
 * The visitor must never lose a message to either, so the form (a) waits out the first 2.5 seconds instead of sending
 * early (a person who fills a form that fast, say with autofill, is delayed a moment, not silently dropped), and
 * (b) asks for a new time when its own is older than 12 hours, then waits again.
 */
export const MIN_FILL_MS = 2500;
export const REFRESH_AFTER_MS = 12 * 60 * 60 * 1000;

/** What the renderer's `/start` answers with, and what the browser hands back: the exact shape `signStartedAt` makes. */
export const STARTED_AT_SHAPE = /^\d{9,11}\.[A-Za-z0-9_-]{22}$/;

export type Started = { token: string; at: number };

/** `mint`: ask for a new time first (none yet, or the one held is old). `waitMs`: how long to wait after that before sending. */
export function startedPlan(held: Started | null, now: number): { mint: boolean; waitMs: number } {
  if (!held || now - held.at >= REFRESH_AFTER_MS) return { mint: true, waitMs: MIN_FILL_MS };
  return { mint: false, waitMs: Math.max(0, MIN_FILL_MS - (now - held.at)) };
}
