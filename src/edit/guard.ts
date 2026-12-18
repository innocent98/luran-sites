/** Shared by the editor API routes: the harness reads/writes local files, so it is dev-only. */
export function editorDisabled(): Response | null {
  if (process.env.NODE_ENV === "production" && process.env.EDITOR_ENABLED !== "1") {
    return Response.json({ ok: false, kind: "error", message: "The editor harness is disabled in production." }, { status: 404 });
  }
  return null;
}

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
