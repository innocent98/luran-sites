// Usage: npx tsx scripts/validate.ts <site.json> [more.json ...]  -> exit 1 on any invalid spec
// Old documents (e.g. the spike's `version: 1`) are migrated first, exactly like the renderer does.
import { readFileSync } from "node:fs";
import { parseSiteSpec } from "../src/spec";

let bad = 0;
for (const f of process.argv.slice(2)) {
  const r = parseSiteSpec(JSON.parse(readFileSync(f, "utf8")));
  if (r.ok) console.log("OK  ", f, r.migratedFrom !== undefined ? `(migrated from v${r.migratedFrom})` : "");
  else {
    bad++;
    console.log("FAIL", f);
    for (const e of r.errors.slice(0, 15)) console.log("   ", e.path || "(root)", "-", e.code, "-", e.message);
  }
}
process.exit(bad ? 1 : 0);
