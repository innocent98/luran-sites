/**
 * Seeded-defect benchmark (Q2). Renders every clean site, then every applicable defect on every site, and scores
 * detection, localisation, blocking and collateral findings. Resumable: finished (site, defect) pairs in
 * docs/qa/bench/results.jsonl are skipped.
 *   npx tsx scripts/qa-bench.ts                    # run what is missing, then write the report
 *   npx tsx scripts/qa-bench.ts --report           # only regenerate docs/qa/seeded-defect-report.md from stored results
 *   npx tsx scripts/qa-bench.ts --sites glow-salon --defects overflow-hero-heading
 * Needs the renderer on QA_RENDER_PORT (default 3110): `npm run build && npx next start -p 3110`.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser } from "../src/qa/browser";
import { runQa } from "../src/qa/runner";
import { tempSite } from "../src/qa/render-target";
import { DEFECTS } from "../src/qa/seed/defects";
import { mockFixtureHost, fixtureBytes } from "../src/qa/seed/fixtures";
import { cleanSummary, judge, summarise, type SeedResult } from "../src/qa/seed/score";
import type { Finding } from "../src/qa/types";

const SITES = ["adebayo-fashion", "mama-nkechi-kitchen", "glow-salon", "gen-adebayo-fashion", "gen-mama-nkechi-kitchen", "gen-glow-salon", "gen-lex-and-partners"];
const OUT = path.resolve("docs/qa/bench");
const RESULTS = path.join(OUT, "results.jsonl");
const CLEAN = path.join(OUT, "clean.json");
const arg = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
const cacheDir = path.resolve(".qa-cache/images");

type Clean = { site: string; findings: Finding[]; durationMs: number; pages: number; summary: { errors: number; warnings: number; info: number } };

async function main() {
  mkdirSync(OUT, { recursive: true });
  const sites = arg("--sites")?.split(",") ?? SITES;
  const defectIds = arg("--defects")?.split(",");
  const defects = DEFECTS.filter((d) => !defectIds || defectIds.includes(d.id));
  if (!process.argv.includes("--report")) {
    const browser = await launchBrowser();
    try {
      const clean: Clean[] = existsSync(CLEAN) ? JSON.parse(readFileSync(CLEAN, "utf8")) : [];
      for (const site of sites) {
        const spec = JSON.parse(readFileSync(`sites/${site}.json`, "utf8"));
        if (!clean.find((c) => c.site === site)) {
          const t = tempSite(spec);
          try {
            const r = await runQa({ baseUrl: t.baseUrl, browser, imageCacheDir: cacheDir, outDir: path.resolve("qa-out/bench/clean", site) });
            clean.push({ site, findings: r.findings, durationMs: r.durationMs, pages: r.viewports[0]?.pages.length ?? 0, summary: r.summary });
            writeFileSync(CLEAN, JSON.stringify(clean, null, 1));
            console.log(`clean ${site}: ${r.summary.errors}E ${r.summary.warnings}W in ${(r.durationMs / 1000).toFixed(1)}s`);
          } finally { t.cleanup(); }
        }
        const baseline = clean.find((c) => c.site === site)!.findings.filter((f) => (f.page ?? "") === "");
        const done = new Set(existsSync(RESULTS) ? readFileSync(RESULTS, "utf8").split("\n").filter(Boolean).map((l) => { const j = JSON.parse(l); return `${j.site}|${j.defect}`; }) : []);
        for (const d of defects) {
          if (done.has(`${site}|${d.id}`)) continue;
          const base = { site, defect: d.id, type: d.type, kind: d.kind, expect: d.expect, shouldBlock: d.shouldBlock };
          const applied = d.apply ? d.apply(spec) : { spec, sectionId: undefined as string | undefined };
          if (!applied) { appendFileSync(RESULTS, JSON.stringify({ ...base, status: "not-applicable", hits: [], detected: false, blocked: false, localised: null, collateral: [], durationMs: 0 }) + "\n"); continue; }
          const t = tempSite(applied.spec);
          try {
            let manifest = !d.oracle; // with an oracle, the defect counts as manifest only if it showed up at ANY viewport
            const mutate = async (page: import("playwright-core").Page) => { await d.mutateDom?.(page); if (d.oracle) manifest = manifest || !!(await page.evaluate(d.oracle)); };
            const r = await runQa({ baseUrl: t.baseUrl, browser, imageCacheDir: cacheDir, pages: ["/"], prepare: mockFixtureHost, mutateDom: mutate, outDir: path.resolve("qa-out/bench/seeded", site, d.id) });
            const failed = r.findings.some((f) => f.code === "QA_PAGE_LOAD_FAILED");
            const j = judge({ expect: d.expect, shouldBlock: d.shouldBlock, targetSection: applied.sectionId, baseline, injected: r.findings });
            const row: SeedResult = { ...base, status: failed ? "render-failed" : manifest ? "ran" : "not-manifest", ...j, durationMs: r.durationMs, note: failed ? r.findings.find((f) => f.code === "QA_PAGE_LOAD_FAILED")!.message : manifest ? undefined : "the renderer neutralised this defect (oracle false): not counted against the checker" };
            appendFileSync(RESULTS, JSON.stringify(row) + "\n");
            console.log(`${site} / ${d.id}: ${row.status} detected=${row.detected} blocked=${row.blocked} collateral=${row.collateral.length}`);
          } finally { t.cleanup(); }
        }
      }
    } finally { await browser.close(); }
  }
  writeReport();
}

function writeReport() {
  const results: SeedResult[] = readFileSync(RESULTS, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const clean: Clean[] = JSON.parse(readFileSync(CLEAN, "utf8"));
  const s = summarise(results);
  const c = cleanSummary(clean);
  writeFileSync(path.join(OUT, "summary.json"), JSON.stringify({ seeded: s, clean: c, fixtureBytes: { huge: fixtureBytes("/huge.png"), largeFlat: fixtureBytes("/large-flat.png") } }, null, 1));
  console.log(JSON.stringify({ detected: s.detected, blocked: s.blockedWhereRequired, collateralErrors: s.collateralErrors, cleanErrors: c.errors }));
}

main().catch((e) => { console.error(e); process.exit(2); });
