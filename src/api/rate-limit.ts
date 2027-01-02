/**
 * A small per-key sliding-window limiter for the checkout routes: one visitor (their IP, from the operator's trusted header) on one site.
 * In memory and per process: a second instance counts separately, so this is a cheap first gate and the API's own limits (6 a minute per
 * visitor per site for checkout, 30 for a quote) stay the authority. Bounded, so a flood of keys cannot grow it without end.
 */
export type Limiter = { hit(key: string, now?: number): { ok: true } | { ok: false; retryAfterSeconds: number } };

export function createLimiter(max: number, windowMs: number, maxKeys = 10_000): Limiter {
  const seen = new Map<string, number[]>();
  return {
    hit(key, now = Date.now()) {
      const recent = (seen.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        seen.set(key, recent);
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
      }
      recent.push(now);
      seen.delete(key); // re-insert last: the Map keeps insertion order, so the oldest keys are the first to go
      seen.set(key, recent);
      if (seen.size > maxKeys) seen.delete(seen.keys().next().value!);
      return { ok: true };
    },
  };
}

// Shared through globalThis like the gate cache: the route handlers are separate bundles in one Node process.
type Limits = { create: Limiter; quote: Limiter; status: Limiter; config: Limiter; signin: Limiter; account: Limiter };
const g = globalThis as unknown as { __lsCheckoutLimits?: Limits };
export const checkoutLimits = () =>
  (g.__lsCheckoutLimits ??= { create: createLimiter(10, 60_000), quote: createLimiter(40, 60_000), status: createLimiter(60, 60_000), config: createLimiter(60, 60_000), signin: createLimiter(10, 60_000), account: createLimiter(60, 60_000) });
