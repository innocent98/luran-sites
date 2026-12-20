/**
 * The parts runtime files shipped in this image (`public/parts/`, written by scripts/build-parts.ts).
 *   manifest.json  { current: "<hash>", hashes: ["<hash>", ...] }   every runtime still served, newest last
 * A published version is pinned to one hash; old files stay while any published version may use them.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export type PartsManifest = { current: string | null; hashes: string[] };
const HASH = /^[0-9a-f]{12}$/;
export const PARTS_DIR = path.join(process.cwd(), "public", "parts");

let cache: { at: number; value: PartsManifest } | null = null;

export function readPartsManifest(dir = PARTS_DIR): PartsManifest {
  const now = Date.now();
  if (dir === PARTS_DIR && cache && now - cache.at < 30_000) return cache.value;
  let value: PartsManifest = { current: null, hashes: [] };
  const f = path.join(dir, "manifest.json");
  if (existsSync(f)) {
    try {
      const raw = JSON.parse(readFileSync(f, "utf8")) as { current?: unknown; hashes?: unknown };
      const hashes = Array.isArray(raw.hashes) ? raw.hashes.filter((h): h is string => typeof h === "string" && HASH.test(h) && existsSync(path.join(dir, `parts.${h}.js`))) : [];
      const current = typeof raw.current === "string" && hashes.includes(raw.current) ? raw.current : null;
      value = { current, hashes };
    } catch {
      /* a broken manifest means no runtime: pages load without parts rather than with a wrong one */
    }
  }
  if (dir === PARTS_DIR) cache = { at: now, value };
  return value;
}
