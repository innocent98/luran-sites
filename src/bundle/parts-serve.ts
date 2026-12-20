/**
 * /_luran/parts.<hash>.js: the parts runtime, shared by every site and addressed by its content hash. Served for every hash the
 * manifest lists (a published version is pinned to the one it was published with), 404 for any other hash.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PARTS_DIR, readPartsManifest } from "./parts-manifest";

const FILE = /^parts\.([0-9a-f]{12})\.js$/;
const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } });

/** null when `file` is not a parts runtime file name (the caller decides what it is); otherwise the file or a 404. */
export function partsFileResponse(file: string, dir = PARTS_DIR): Response | null {
  const m = FILE.exec(file);
  if (!m) return null;
  if (!readPartsManifest(dir).hashes.includes(m[1])) return notFound();
  const f = path.join(dir, file);
  if (!existsSync(f)) return notFound();
  return new Response(readFileSync(f), {
    headers: { "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "cache-control": "public, max-age=31536000, immutable" },
  });
}

/**
 * /_luran/preview-bridge.js: the dashboard bridge. Only the cookie-gated preview route serves it (the public asset path does not),
 * and never with a cache header, so a published page can neither load nor keep it.
 */
export function bridgeFileResponse(dir = PARTS_DIR): Response {
  const f = path.join(dir, "preview-bridge.js");
  if (!existsSync(f)) return notFound();
  return new Response(readFileSync(f), {
    headers: { "content-type": "text/javascript; charset=utf-8", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "cache-control": "private, no-store" },
  });
}
