// Emits JSON Schema files from the zod contract so non-TS code (the Python backend) uses the SAME rules.
// Run: npx tsx scripts/gen-schemas.ts      (CI fails if the committed files differ: see contract.test.ts)
import { z } from "zod";
import { writeFileSync, mkdirSync } from "node:fs";
import { SiteSpec, BusinessBrief, EditOps, LATEST_SCHEMA_VERSION } from "../src/spec";
import { Bound, ByHostResponse, RevalidateBody } from "../src/api/schema";

const CROSS_RULES_NOTE =
  "STRUCTURE ONLY. JSON Schema cannot express the cross-field rules: duplicate_page_id, duplicate_page_slug, missing_home_page, " +
  "nav_target_missing, duplicate_section_id. Implement them as documented on crossRuleIssues() in src/spec/schema.ts and " +
  "verify with fixtures/contract/invalid. URL rules are the `pattern`s below (no flags; end anchor is (?![\\s\\S]) on purpose). " +
  "`format: email` is advisory in most validators; enforce it explicitly.";

export function buildSchemas() {
  const out = { "site-spec": SiteSpec, brief: BusinessBrief, "edit-ops": EditOps, "public-api-by-host": ByHostResponse, "public-api-bound": Bound, "public-api-revalidate": RevalidateBody } as const;
  return Object.fromEntries(
    Object.entries(out).map(([name, schema]) => {
      const js = z.toJSONSchema(schema, { target: "draft-7", unrepresentable: "any", io: "input" }) as Record<string, unknown>;
      if (name === "site-spec") {
        js.title = "SiteSpec";
        js.$comment = CROSS_RULES_NOTE;
        js["x-schema-version"] = LATEST_SCHEMA_VERSION;
      }
      return [name, js];
    }),
  ) as Record<string, Record<string, unknown>>;
}

if (process.argv[1]?.endsWith("gen-schemas.ts")) {
  mkdirSync("schema", { recursive: true });
  for (const [name, js] of Object.entries(buildSchemas())) {
    writeFileSync(`schema/${name}.schema.json`, JSON.stringify(js, null, 2) + "\n");
    console.log("wrote", `schema/${name}.schema.json`);
  }
}
