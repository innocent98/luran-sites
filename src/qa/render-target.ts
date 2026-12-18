/**
 * Renders a spec through the multi-tenant renderer by writing a temp `sites/qa-<id>.json` and addressing
 * `qa-<id>.localhost:<port>`. The file is removed afterwards and git-ignored; never commit one.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export type TempSite = { slug: string; baseUrl: string; file: string; cleanup: () => void };

export function tempSite(spec: unknown, opts: { port?: number; sitesDir?: string; prefix?: string } = {}): TempSite {
  const slug = `${opts.prefix ?? "qa"}-${randomBytes(4).toString("hex")}`;
  const dir = opts.sitesDir ?? path.join(process.cwd(), "sites");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${slug}.json`);
  writeFileSync(file, JSON.stringify({ ...(spec as object), slug }, null, 2));
  const port = opts.port ?? Number(process.env.QA_RENDER_PORT ?? 3110);
  return { slug, baseUrl: `http://${slug}.localhost:${port}`, file, cleanup: () => rmSync(file, { force: true }) };
}
