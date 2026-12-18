/**
 * POST /api/edit  { spec, instruction, selectedSectionId?, viewingPageSlug?, recent? }
 *   200 { ok:true,  kind:"edit", summary, ops, spec, usage }
 *   200 { ok:false, kind:"unsupported", reason, suggestion, usage }   (a refusal is not an error)
 *   200 { ok:false, kind:"clarify", question, usage }
 *   200 { ok:false, kind:"noop", message, usage }                    (ops were valid but changed nothing)
 *   422 { ok:false, kind:"rejected", message, errors, usage }          (ops failed validation twice)
 *   400 bad input, 404 disabled in production, 502 upstream model error, 503 not configured
 * The key stays server-side (process.env.OPENAI_API_KEY). Content is never logged.
 */
import { SiteSpec } from "../../../spec";
import { proposeEdit } from "../../../edit/propose";
import { editorDisabled } from "../../../edit/guard";

const MAX_BODY = 1_500_000;

export async function POST(request: Request) {
  const disabled = editorDisabled(request);
  if (disabled) return disabled;

  const text = await request.text();
  if (text.length > MAX_BODY) return Response.json({ ok: false, kind: "error", message: "request too large" }, { status: 413 });
  let body: { spec?: unknown; instruction?: unknown; selectedSectionId?: unknown; viewingPageSlug?: unknown; recent?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ ok: false, kind: "error", message: "body must be JSON" }, { status: 400 });
  }

  const instruction = typeof body.instruction === "string" ? body.instruction.trim() : "";
  if (!instruction || instruction.length > 1000) {
    return Response.json({ ok: false, kind: "error", message: "instruction must be 1-1000 characters" }, { status: 400 });
  }
  const spec = SiteSpec.safeParse(body.spec);
  if (!spec.success) {
    return Response.json({ ok: false, kind: "error", message: "spec is not a valid SiteSpec", errors: spec.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 400 });
  }
  const selected = typeof body.selectedSectionId === "string" ? body.selectedSectionId : null;
  const viewingPageSlug = typeof body.viewingPageSlug === "string" && /^[a-z0-9-]{0,40}$/.test(body.viewingPageSlug) ? body.viewingPageSlug : null;
  const recent = Array.isArray(body.recent)
    ? body.recent
        .filter((r): r is { instruction: string; summary: string } => !!r && typeof r.instruction === "string" && typeof r.summary === "string")
        .map((r) => ({ instruction: r.instruction.slice(0, 300), summary: r.summary.slice(0, 300) }))
        .slice(-4)
    : [];

  const result = await proposeEdit({ spec: spec.data, instruction, selectedSectionId: selected, viewingPageSlug, recent });
  switch (result.kind) {
    case "edit":
    case "unsupported":
    case "clarify":
    case "noop":
      return Response.json(result);
    case "rejected":
      return Response.json(result, { status: 422 });
    case "error":
      return Response.json(result, { status: process.env.OPENAI_API_KEY ? 502 : 503 });
  }
}
