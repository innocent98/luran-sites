/**
 * Build the parts runtime (src/parts/index.ts) into ONE minified file, named by the hash of its bytes:
 *   public/parts/parts.<hash12>.js   and   public/parts/manifest.json  { current, hashes }
 * Old hashes stay in `hashes` and on disk, because a published version pins the runtime it was published with
 * (it keeps loading that file after a new runtime ships). Nothing here ever deletes a file; `--check` verifies the committed
 * build is the one this source makes (CI runs it).
 *
 *   npx tsx scripts/build-parts.ts           build and update the manifest
 *   npx tsx scripts/build-parts.ts --check   exit 1 if the committed `current` is not what the source builds
 */
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const OUT = path.join(process.cwd(), "public", "parts");
const MANIFEST = path.join(OUT, "manifest.json");

/** The preview bridge (src/bridge): one fixed-name file, served only to a signed preview. Checked together with the runtime. */
export async function buildBridge(): Promise<string> {
  return bundle("src/bridge/preview-bridge.ts");
}

export async function buildParts(): Promise<{ hash: string; code: string }> {
  const code = await bundle("src/parts/index.ts");
  return { hash: createHash("sha256").update(code).digest("hex").slice(0, 12), code };
}

async function bundle(entry: string): Promise<string> {
  const r = await build({
    entryPoints: [path.join(process.cwd(), entry)],
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2020",
    platform: "browser",
    legalComments: "none",
    write: false,
    charset: "utf8",
    logLevel: "silent",
  });
  return r.outputFiles[0].text;
}

const readManifest = (): { current: string | null; hashes: string[] } => (existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : { current: null, hashes: [] });

async function main() {
  const { hash, code } = await buildParts();
  const m = readManifest();
  if (process.argv.includes("--check")) {
    const bridge = path.join(OUT, "preview-bridge.js");
    if (!existsSync(bridge) || readFileSync(bridge, "utf8") !== (await buildBridge())) {
      console.error("preview bridge is stale. Run: npx tsx scripts/build-parts.ts");
      process.exit(1);
    }
    if (m.current !== hash || !existsSync(path.join(OUT, `parts.${hash}.js`))) {
      console.error(`parts runtime is stale: source builds ${hash}, manifest says ${m.current}. Run: npx tsx scripts/build-parts.ts`);
      process.exit(1);
    }
    console.log(`parts runtime up to date: ${hash}`);
    return;
  }
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, `parts.${hash}.js`), code);
  writeFileSync(path.join(OUT, "preview-bridge.js"), await buildBridge());
  writeFileSync(MANIFEST, JSON.stringify({ current: hash, hashes: [...new Set([...m.hashes, hash])] }, null, 2) + "\n");
  console.log(`parts.${hash}.js (${code.length} bytes), ${new Set([...m.hashes, hash]).size} hash(es) kept`);
}

if (process.argv[1]?.endsWith("build-parts.ts")) void main();
