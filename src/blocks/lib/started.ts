/**
 * Timing rules for the signed `startedAt` (src/api/started-at.ts). Pure, so they are testable without a browser.
 *
 * The API drops an entry whose form was shown under 2 seconds ago, and one whose signed time is older than 2 hours.
 * Both ends count whole seconds (the signed epoch is floored), so the real margin of a wait is up to one second less than it
 * looks. The visitor must never lose a message to either, so the form (a) waits out the first 3 seconds instead of sending
 * early (a person who fills a form that fast, say with autofill, is delayed a moment, not silently dropped), and
 * (b) asks for a new time when its own is older than 1 hour (half the API's limit), then waits again.
 */
export const MIN_FILL_MS = 3000;
export const REFRESH_AFTER_MS = 60 * 60 * 1000;

/** What the renderer's `/start` answers with, and what the browser hands back: the exact shape `signStartedAt` makes. */
export const STARTED_AT_SHAPE = /^\d{9,11}\.[A-Za-z0-9_-]{22}$/;

export type Started = { token: string; at: number };

/** `mint`: ask for a new time first (none yet, or the one held is old). `waitMs`: how long to wait after that before sending. */
export function startedPlan(held: Started | null, now: number): { mint: boolean; waitMs: number } {
  if (!held || now - held.at >= REFRESH_AFTER_MS) return { mint: true, waitMs: MIN_FILL_MS };
  return { mint: false, waitMs: Math.max(0, MIN_FILL_MS - (now - held.at)) };
}
