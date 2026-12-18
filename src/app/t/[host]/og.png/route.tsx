import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { loadTenant, type TenantParams } from "../../../tenant";

export const revalidate = 3600;
export const dynamic = "force-static";
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

/** 1200x630 share card drawn from the site's own palette and name. No remote images are fetched (no SSRF, no cost). */
export async function GET(_req: Request, ctx: { params: Promise<Omit<TenantParams, "path">> }) {
  const { site } = await loadTenant(ctx.params);
  const { meta, theme } = site.spec;
  const p = theme.palette;
  const font = await readFile(path.join(process.cwd(), "src/app/t/[host]/og.png/inter-bold.ttf"));
  const name = meta.name.length > 48 ? `${meta.name.slice(0, 47)}…` : meta.name;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: p.background, color: p.text, fontFamily: "Inter" }}>
        <div style={{ width: 36, height: "100%", background: p.primary, display: "flex" }} />
        <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "72px 80px" }}>
          <div style={{ display: "flex", width: 120, height: 12, background: p.accent }} />
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ fontSize: name.length > 24 ? 84 : 112, lineHeight: 1.02, letterSpacing: -2, display: "flex" }}>{name}</div>
            {meta.tagline ? <div style={{ marginTop: 28, fontSize: 40, lineHeight: 1.25, color: p.muted, display: "flex" }}>{meta.tagline.length > 90 ? `${meta.tagline.slice(0, 89)}…` : meta.tagline}</div> : null}
          </div>
          <div style={{ fontSize: 30, color: p.muted, display: "flex" }}>{site.primaryHost}</div>
        </div>
      </div>
    ),
    { width: 1200, height: 630, fonts: [{ name: "Inter", data: font, weight: 700, style: "normal" }], headers: { "cache-control": "public, s-maxage=3600, stale-while-revalidate=86400" } },
  );
}
