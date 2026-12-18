/**
 * Local QA CLI.
 *   npx tsx scripts/qa.ts sites/adebayo-fashion.json            # render via the dev/prod server on QA_RENDER_PORT (3110)
 *   npx tsx scripts/qa.ts --url http://adebayo-fashion.localhost:3110   # QA an already-rendered URL
 * Options: --out <dir> (screenshots + report.json), --viewports 360,768,1280, --external (probe external links)
 * Exit code 1 when the report is blocked (any error-level finding).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runQa, tempSite } from "../src/qa";
import { DEFAULT_VIEWPORTS } from "../src/qa/types";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const url = arg("--url");
  const file = process.argv.slice(2).find((a) => a.endsWith(".json"));
  const out = path.resolve(arg("--out") ?? `qa-out/${Date.now().toString(36)}`);
  const widths = arg("--viewports")?.split(",").map(Number);
  const viewports = widths ? DEFAULT_VIEWPORTS.filter((v) => widths.includes(v.width)) : undefined;
  let temp: ReturnType<typeof tempSite> | undefined;
  let baseUrl = url;
  if (!baseUrl) {
    if (!file) throw new Error("give a site JSON path or --url");
    temp = tempSite(JSON.parse(readFileSync(file, "utf8")));
    baseUrl = temp.baseUrl;
  }
  try {
    mkdirSync(out, { recursive: true });
    const report = await runQa({ baseUrl, outDir: out, viewports, checkExternalLinks: process.argv.includes("--external"), imageCacheDir: path.resolve(".qa-cache/images") });
    writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
    console.log(`${report.summary.errors} errors, ${report.summary.warnings} warnings, ${report.summary.info} info in ${(report.durationMs / 1000).toFixed(1)}s -> ${out}`);
    for (const f of report.findings.filter((f) => f.severity !== "info")) console.log(`  [${f.severity}] ${f.code} ${f.viewports.join("/")}${f.sectionId ? " #" + f.sectionId : ""}: ${f.message}`);
    process.exitCode = report.blocked ? 1 : 0;
  } finally {
    temp?.cleanup();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(2);
});
