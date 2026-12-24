/**
 * The QA worker against bundle sites, served the way the renderer serves them (src/qa/seed/bundle-site.ts): the four corpus sites, the same four with
 * every image slot bound, the four seeded defects, and one DRAFT run. Writes the worker's own JSON reports to docs/evidence/bundle-qa/ and prints
 * one line per site. No network: Google Fonts and Cloudinary are answered locally. Needs a Chromium (QA_CHROMIUM_PATH or the Playwright cache).
 *   npx tsx scripts/bundle-qa-evidence.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launchBrowser } from "../src/qa/browser";
import { redactSecrets } from "../src/qa/preview-session";
import { runQa } from "../src/qa/runner";
import { bindSlots, loadBundleFixture, mockExternalHosts, serveBundleSite } from "../src/qa/seed/bundle-site";

const OUT = path.join(process.cwd(), "docs", "evidence", "bundle-qa");
const CORPUS = ["store-fashion", "portfolio-developer", "law-firm", "restaurant"];
const SEEDED = ["seeded-overflow", "seeded-unfilled-slot", "seeded-csp", "seeded-motion"];
const TOKEN = "draft-token-placeholder-not-a-secret";

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await launchBrowser();
  const summary: Record<string, unknown>[] = [];
  const save = (name: string, report: unknown) => writeFileSync(path.join(OUT, `${name}.json`), redactSecrets(JSON.stringify(report, null, 2)) + "\n");
  const line = (name: string, r: Awaited<ReturnType<typeof runQa>>) => {
    const codes = [...new Set(r.findings.map((f) => `${f.severity[0]}:${f.code}`))].sort();
    console.log(`${name.padEnd(30)} blocked=${r.blocked} errors=${r.summary.errors} warnings=${r.summary.warnings} info=${r.summary.info}  ${codes.join(" ")}`);
    summary.push({ site: name, blocked: r.blocked, summary: r.summary, codes });
  };
  const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null; // e.g. ONLY=seeded to rerun part of the set
  const once = async (label: string, files: { published: string; draft?: string }, extra: { bind?: boolean; preview?: boolean; bound?: string } = {}) => {
    if (only && !only.test(label)) return;
    const published = loadBundleFixture(files.published).bundle;
    const draft = files.draft ? loadBundleFixture(files.draft).bundle : undefined;
    const site = await serveBundleSite({ published: extra.bind ? bindSlots(published) : published, draft, draftToken: draft ? TOKEN : undefined, name: `ev-${label}`.slice(0, 40), bound: extra.bound ?? "restaurant" });
    try {
      const report = await runQa({ baseUrl: site.origin, id: `evidence-${label}`, browser, prepare: mockExternalHosts, maxPages: 6, ...(draft ? { preview: { token: TOKEN } } : {}) });
      save(label, report);
      line(label, report);
    } finally {
      await site.close();
    }
  };
  try {
    for (const n of CORPUS) await once(n, { published: `fixtures/bundles/valid/${n}.json` }, { bound: n });
    for (const n of CORPUS) await once(`${n}-slots-bound`, { published: `fixtures/bundles/valid/${n}.json` }, { bound: n, bind: true });
    for (const n of SEEDED) await once(n, { published: `fixtures/qa/bundles/${n}.json` });
    // a DRAFT: the published version is the clean restaurant, the draft is the overflowing one; the worker must report the draft's defect
    await once("draft-overflow", { published: "fixtures/bundles/valid/restaurant.json", draft: "fixtures/qa/bundles/seeded-overflow.json" });
  } finally {
    await browser.close();
  }
  if (!only) writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
}
main().catch((e) => {
  console.error(e);
  process.exit(2);
});
