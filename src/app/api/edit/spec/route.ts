/** GET /api/edit/spec?slug=<slug>[&edited=1]  -> { ok:true, spec, source } (validated), dev harness only. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { SiteSpec } from "../../../../spec";
import { editorDisabled, SLUG_RE } from "../../../../edit/guard";

export async function GET(request: Request) {
  const disabled = editorDisabled(request);
  if (disabled) return disabled;
  const url = new URL(request.url);
  const slug = url.searchParams.get("slug") ?? "";
  if (!SLUG_RE.test(slug)) return Response.json({ ok: false, message: "bad slug" }, { status: 400 });
  const wantEdited = url.searchParams.get("edited") === "1";
  const dir = path.join(process.cwd(), "sites");
  const candidates = wantEdited ? [`${slug}.edited.json`, `${slug}.json`] : [`${slug}.json`];
  for (const name of candidates) {
    let raw: string;
    try {
      raw = await readFile(path.join(dir, name), "utf8");
    } catch {
      continue;
    }
    const parsed = SiteSpec.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return Response.json({ ok: false, message: `${name} is not a valid SiteSpec`, errors: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`) }, { status: 422 });
    }
    return Response.json({ ok: true, spec: parsed.data, source: name });
  }
  return Response.json({ ok: false, message: `no site "${slug}"` }, { status: 404 });
}
