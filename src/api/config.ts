/** Renderer environment. Switching from the local mock to the real API is configuration only. */
export type SourceMode = "api" | "disk";

export function sourceMode(): SourceMode {
  const m = process.env.SITES_SOURCE;
  if (m === "api" || m === "disk") return m;
  return process.env.LURAN_API_BASE ? "api" : "disk";
}

export const apiBase = () => (process.env.LURAN_API_BASE ?? "http://127.0.0.1:4010/api/v1").replace(/\/+$/, "");
export const rendererKey = () => process.env.RENDERER_KEY ?? "";
export const revalidateSecret = () => process.env.REVALIDATE_SECRET ?? "";
export const sitesDomain = () => (process.env.SITES_DOMAIN ?? "localhost").toLowerCase();
/** Seconds the data cache keeps a by-host result (the purge path is /api/revalidate). */
export const BY_HOST_TTL_S = 60;
