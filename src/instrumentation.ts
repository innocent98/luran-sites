/**
 * Runs once when the server process starts (Next.js instrumentation hook). It carries the fail-closed config check:
 * a production renderer with a missing or placeholder setting exits non-zero before it serves a single request, so the
 * orchestrator sees a crash loop (loud) instead of a renderer that quietly mis-serves (silent).
 * The check itself is src/config/production-env.ts; it skips the image build, development and test.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { registerNode } = await import("./instrumentation-node");
    registerNode();
  }
}
