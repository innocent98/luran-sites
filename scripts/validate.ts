// Usage: npx tsx scripts/validate.ts <site.json> [more.json ...]  -> exit 1 on any invalid spec
import { readFileSync } from "node:fs";
import { SiteSpec } from "../src/spec";

let bad = 0;
for (const f of process.argv.slice(2)) {
  const r = SiteSpec.safeParse(JSON.parse(readFileSync(f, "utf8")));
  if (r.success) console.log("OK  ", f);
  else {
    bad++;
    console.log("FAIL", f);
    for (const i of r.error.issues.slice(0, 15)) console.log("   ", i.path.join("."), "-", i.message);
  }
}
process.exit(bad ? 1 : 0);
