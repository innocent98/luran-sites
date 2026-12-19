import { assertBootEnv } from "./config/production-env";

/**
 * Node-only part of the start-up hook (kept out of instrumentation.ts so the Edge bundle never sees process.exit).
 * Logs the unsafe settings (names and rules, never values) and exits 1: the process manager sees a crash loop, loudly.
 */
export function registerNode() {
  try {
    assertBootEnv();
  } catch (e) {
    console.error(`[luran-sites] ${(e as Error).message}`);
    process.exit(1);
  }
}
