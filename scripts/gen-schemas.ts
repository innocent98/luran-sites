// Emits JSON Schema files from the zod contract so non-TS code (the Python generator) uses the SAME rules.
import { z } from "zod";
import { writeFileSync, mkdirSync } from "node:fs";
import { SiteSpec, BusinessBrief, EditOps } from "../src/spec";

mkdirSync("schema", { recursive: true });
const out = { "site-spec": SiteSpec, brief: BusinessBrief, "edit-ops": EditOps } as const;
for (const [name, schema] of Object.entries(out)) {
  const js = z.toJSONSchema(schema, { target: "draft-7", unrepresentable: "any", io: "input" });
  writeFileSync(`schema/${name}.schema.json`, JSON.stringify(js, null, 2) + "\n");
  console.log("wrote", `schema/${name}.schema.json`);
}
