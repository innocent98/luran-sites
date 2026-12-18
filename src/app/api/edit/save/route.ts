/** POST /api/edit/save { slug, spec } -> writes sites/<slug>.edited.json. Never touches <slug>.json. */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { SiteSpec } from "../../../../spec";
import { editorDisabled, SLUG_RE } from "../../../../edit/guard";

export async function POST(request: Request) {
  const disabled = editorDisabled(request);
  if (disabled) return disabled;
  let body: { slug?: unknown; spec?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, message: "body must be JSON" }, { status: 400 });
  }
  const slug = typeof body.slug === "string" ? body.slug : "";
  if (!SLUG_RE.test(slug)) return Response.json({ ok: false, message: "bad slug" }, { status: 400 });
  const spec = SiteSpec.safeParse(body.spec);
  if (!spec.success) return Response.json({ ok: false, message: "spec is not a valid SiteSpec" }, { status: 400 });
  const file = `${slug}.edited.json`;
  await writeFile(path.join(process.cwd(), "sites", file), JSON.stringify(spec.data, null, 2) + "\n", "utf8");
  return Response.json({ ok: true, file: `sites/${file}` });
}
