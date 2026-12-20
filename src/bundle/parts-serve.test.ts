// Run: npx tsx --test src/bundle/parts-serve.test.ts
// T5: a published version is pinned to the parts runtime it was published with.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bridgeFileResponse, partsFileResponse } from "./parts-serve";
import { assetResponse } from "./serve";
import { readPartsManifest } from "./parts-manifest";
import { documentResponse, type PublishedBundle } from "./serve";
import { validateBundle } from "./schema";
import { readFileSync } from "node:fs";

const OLD = "aaaaaaaaaaaa";
const NEW = "bbbbbbbbbbbb";

function shipped(hashes: string[], current: string | null) {
  const dir = mkdtempSync(path.join(tmpdir(), "parts-"));
  for (const h of hashes) writeFileSync(path.join(dir, `parts.${h}.js`), `/* runtime ${h} */`);
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ current, hashes }));
  return dir;
}
const BOUND = JSON.parse(readFileSync("fixtures/bound/adebayo-fashion.json", "utf8"));
function site(partsHash: string | null): PublishedBundle {
  const r = validateBundle(JSON.parse(readFileSync("fixtures/bundles/valid/restaurant.json", "utf8")).bundle);
  if (!r.ok) throw new Error("corpus");
  return { kind: "published_bundle", siteId: "s", versionId: "v", etag: "e", host: "pin.sites.test", primaryHost: "pin.sites.test", publishedAt: null, bundle: r.bundle, partsHash, bound: BOUND, plan: { poweredByRequired: false } };
}
const scriptOf = async (r: Response) => /\/_luran\/parts\.([0-9a-f]{12})\.js/.exec(await r.text())?.[1];

test("an old published version keeps loading its pinned runtime after a new runtime ships", async () => {
  const dir = shipped([OLD, NEW], NEW); // the image now ships both; new publishes pin NEW
  const m = readPartsManifest(dir);
  assert.deepEqual(m, { current: NEW, hashes: [OLD, NEW] });

  const opts = { preview: false, parts: { current: m.current }, host: "pin.sites.test" };
  assert.equal(await scriptOf(documentResponse(site(OLD), [], opts)), OLD, "the old version's page still names the old runtime");
  assert.equal(await scriptOf(documentResponse(site(NEW), [], opts)), NEW);

  const old = partsFileResponse(`parts.${OLD}.js`, dir)!;
  assert.equal(old.status, 200);
  assert.equal(await old.text(), `/* runtime ${OLD} */`, "and that file is still served, byte for byte");
  assert.equal(old.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(old.headers.get("content-type"), "text/javascript; charset=utf-8");
});

test("an unpinned version (a draft) runs the current runtime", async () => {
  const dir = shipped([OLD, NEW], NEW);
  const r = documentResponse(site(null), [], { preview: true, parts: { current: readPartsManifest(dir).current }, host: "pin.sites.test" });
  assert.equal(await scriptOf(r), NEW);
});

test("a hash the image does not ship is a 404, and so is anything that is not a parts file", () => {
  const dir = shipped([OLD], OLD);
  assert.equal(partsFileResponse(`parts.${NEW}.js`, dir)!.status, 404);
  assert.equal(partsFileResponse("parts.../../etc.js", dir), null, "not a parts file name: the caller handles it");
  assert.equal(partsFileResponse("parts.AAAAAAAAAAAA.js", dir), null);
  assert.equal(partsFileResponse("site.0123456789ab.js", dir), null);
});

test("a file on disk that the manifest does not list is not served", () => {
  const dir = shipped([OLD, NEW], OLD);
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ current: OLD, hashes: [OLD] }));
  assert.equal(partsFileResponse(`parts.${NEW}.js`, dir)!.status, 404);
});

test("a missing or broken manifest means no runtime, never a wrong one", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "parts-"));
  assert.deepEqual(readPartsManifest(dir), { current: null, hashes: [] });
  writeFileSync(path.join(dir, "manifest.json"), "{not json");
  assert.deepEqual(readPartsManifest(dir), { current: null, hashes: [] });
  assert.equal(partsFileResponse(`parts.${OLD}.js`, dir)!.status, 404);
});

test("the committed manifest lists a runtime that exists, and the shipped hashes all exist", () => {
  const m = readPartsManifest();
  assert.ok(m.current, "public/parts has a current runtime (run: npm run build:parts)");
  assert.ok(m.hashes.includes(m.current!));
});

test("the preview bridge: served only by the preview path, never cacheable, and the public asset path does not have it", async () => {
  const dir = shipped([OLD], OLD);
  assert.equal(bridgeFileResponse(dir).status, 404, "nothing built means no bridge");
  writeFileSync(path.join(dir, "preview-bridge.js"), "/* bridge */");
  const r = bridgeFileResponse(dir);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "private, no-store");
  assert.equal(partsFileResponse("preview-bridge.js", dir), null, "it is not a parts file");
  for (const preview of [false, true]) assert.equal(assetResponse(site(null), "preview-bridge.js", "pin.sites.test", preview).status, 404);
  assert.ok(readFileSync("public/parts/preview-bridge.js", "utf8").length > 200, "the committed build exists");
});
