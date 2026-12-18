/**
 * Q3 evaluation: does the visual-critique loop fix defects without making things worse?
 *  seeded: spec-level seeded defects on the 3 showcase sites; real: 10 generator outputs (docs/spike/b-runs/luna-strict-v4).
 *   OPENAI_API_KEY=... npx tsx scripts/qa-critique-eval.ts --models gpt-6-luna [--judge <m>] [--approve-usd <n>] [--set seeded|real] [--only <substr>] [--report]
 * Resumable: a case with a result file is skipped. Needs the renderer on QA_RENDER_PORT (3110).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import OpenAI from "openai";
import { SiteSpec } from "../src/spec";
import { migrateToLatest } from "../src/spec/migrate";

/** Older generator output (`version: 1`) is migrated to the current contract before parsing. */
function load(raw: unknown): SiteSpec {
  const m = migrateToLatest(raw);
  if (!m.ok) throw new Error(`cannot migrate: ${m.error.message}`);
  return SiteSpec.parse(m.doc);
}
import { launchBrowser } from "../src/qa/browser";
import { judgePair } from "../src/qa/critique/judge";
import { checkSpend, DEFAULT_JUDGE } from "../src/qa/critique/spend-guard";
import { runCritiqueLoop, renderSnap } from "../src/qa/critique/loop";
import { claudeProvider, openAiProvider } from "../src/qa/critique/provider";
import { DEFECTS } from "../src/qa/seed/defects";
import { mockFixtureHost } from "../src/qa/seed/fixtures";

const argv = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
const OUT = path.resolve(argv("--out") ?? "docs/qa/critique");
const arg = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
const SEEDED = ["overflow-hero-heading", "overflow-product-name", "contrast-body-text", "contrast-surface-tone", "alt-filename", "link-404", "image-broken", "image-huge-original"];
const SHOWCASE = ["adebayo-fashion", "mama-nkechi-kitchen", "glow-salon"];
const REAL = ["adebayo-fashion.run1", "adebayo-fashion.run2", "adebayo-fashion.run3", "mama-nkechi-kitchen.run1", "mama-nkechi-kitchen.run2", "mama-nkechi-kitchen.run3", "glow-salon.run1", "glow-salon.run2", "glow-salon.run3", "lex-and-partners.run1"];

type Case = { id: string; set: "seeded" | "real"; spec: SiteSpec; defect?: string; expect?: string[]; sectionId?: string };

function cases(): Case[] {
  const out: Case[] = [];
  const set = arg("--set");
  if (!set || set === "seeded") {
    for (const site of SHOWCASE) {
      const clean = JSON.parse(readFileSync(`sites/${site}.json`, "utf8"));
      for (const id of SEEDED) {
        const d = DEFECTS.find((x) => x.id === id)!;
        const a = d.apply!(clean);
        if (!a) continue;
        out.push({ id: `seeded.${site}.${id}`, set: "seeded", spec: load(a.spec), defect: id, expect: d.expect, sectionId: a.sectionId });
      }
    }
  }
  if (!set || set === "real") {
    for (const r of REAL) out.push({ id: `real.${r}`, set: "real", spec: load(JSON.parse(readFileSync(`docs/spike/b-runs/luna-strict-v4/${r}.json`, "utf8"))) });
  }
  const only = arg("--only");
  const exact = arg("--cases")?.split(",");
  const list = only ? out.filter((c) => c.id.includes(only)) : out;
  return exact ? list.filter((c) => exact.includes(c.id)) : list;
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (process.argv.includes("--report")) return report();
  const models = (arg("--models") ?? "gpt-6-luna").split(",");
  // Nothing paid starts without an estimate; a run above $0.50 needs --approve-usd, and a judge other than the cheap default needs --judge.
  const pending = cases().filter((c) => models.some((m) => !existsSync(path.join(OUT, `${c.id}.${m}.json`)))).length;
  const approve = arg("--approve-usd");
  const guard = checkSpend({ models, loops: pending, judgeFlag: arg("--judge"), approveUsd: approve === undefined ? undefined : Number(approve) });
  const est = guard.estimate?.totalUsd;
  console.log(`estimate: ${est == null ? "unknown" : "$" + est.toFixed(3)} for ${pending} case(s) x ${models.join("+")}, judge ${arg("--judge") ?? DEFAULT_JUDGE}`);
  if (!guard.ok) {
    console.error(`REFUSED: ${guard.reason}`);
    process.exit(2);
  }
  const JUDGE = guard.judge;
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 120_000, maxRetries: 4 });
  const browser = await launchBrowser();
  const cache = path.resolve(".qa-cache/images");
  const maxUsd = Number(arg("--max-usd") ?? "Infinity"); // hard stop for this invocation (critic + judge estimates)
  let spent = 0;
  try {
    for (const c of cases()) {
      if (spent >= maxUsd) { console.log(`STOP: estimated spend ${spent.toFixed(3)} reached --max-usd ${maxUsd}`); break; }
      const todo = models.filter((m) => !existsSync(path.join(OUT, `${c.id}.${m}.json`)));
      if (!todo.length) continue;
      const shots = path.resolve("qa-out/critique", c.id);
      const initial = await renderSnap(c.spec, { browser, outDir: path.join(shots, "initial"), imageCacheDir: cache, prepare: mockFixtureHost });
      await Promise.all(todo.map(async (m) => {
        try {
          const r = await runCritiqueLoop({ spec: c.spec, provider: m.startsWith("claude") ? claudeProvider(process.env.ANTHROPIC_API_KEY ?? "", m) : openAiProvider(m, client), browser, outDir: path.join(shots, m), imageCacheDir: cache, initial, prepare: mockFixtureHost });
          const changed = JSON.stringify(r.finalSpec) !== JSON.stringify(c.spec);
          let judge = null;
          if (changed) {
            const pick = (s: typeof r.before) => [...s.tiles.mobile.slice(0, 3), ...s.tiles.desktop.slice(0, 2)];
            judge = await judgePair({ client, model: JUDGE, before: pick(r.before), after: pick(r.after), seed: [...c.id].reduce((n, ch) => n + ch.charCodeAt(0), 0) }).catch((e) => ({ error: (e as Error).message.slice(0, 120) }));
          }
          const slim = (fs: typeof r.before.findings) => fs.filter((f) => f.severity !== "info").map((f) => ({ code: f.code, severity: f.severity, sectionId: f.sectionId, viewports: f.viewports }));
          const row = {
            case: c.id, set: c.set, defect: c.defect, expect: c.expect, sectionId: c.sectionId, model: m, tested: r.tested, changed,
            rounds: r.rounds.map((x) => ({ round: x.round, kind: x.kind, summary: x.summary, ops: x.ops, message: x.message, applied: x.applied, reverted: x.reverted, newErrors: x.newErrors, usage: x.usage, renderMs: x.renderMs })),
            before: slim(r.before.findings), after: slim(r.after.findings),
            llmUsd: r.llmUsd, llmMs: r.llmMs, regressionsIntroduced: r.regressionsIntroduced, judge,
          };
          spent += (r.llmUsd ?? 0) + (judge && "inTokens" in judge ? (judge.inTokens * 1.25 + judge.outTokens * 10) / 1e6 : 0); // judge price is a guess, see docs/qa/spend.md
          writeFileSync(path.join(OUT, `${c.id}.${m}.json`), JSON.stringify(row, null, 1));
          console.log(`${c.id} ${m}: rounds=${r.rounds.map((x) => x.kind + (x.reverted ? "(reverted)" : "")).join(",")} before=${row.before.length} after=${row.after.length} usd=${r.llmUsd?.toFixed(5)} judge=${judge && "meanBefore" in judge ? `${judge.meanBefore}->${judge.meanAfter}` : judge ? "err" : "-"}`);
        } catch (e) {
          console.log(`${c.id} ${m}: FAILED ${(e as Error).message.slice(0, 120)}`);
        }
      }));
    }
  } finally { await browser.close(); }
  report();
}

/** `--report` only summarises: keep the judge the existing results were scored with (gpt-5.5 for the committed runs). */
function previousJudge(): string {
  try {
    return JSON.parse(readFileSync(path.join(OUT, "summary.json"), "utf8")).judgeModel ?? DEFAULT_JUDGE;
  } catch {
    return DEFAULT_JUDGE;
  }
}

function report() {
  const rows = readdirSync(OUT).filter((f) => f.endsWith(".json") && f !== "summary.json").map((f) => JSON.parse(readFileSync(path.join(OUT, f), "utf8")));
  const models = [...new Set(rows.map((r) => r.model as string))];
  const summary: Record<string, unknown> = {};
  const keyOf = (f: { code: string; sectionId?: string }) => `${f.code}|${f.sectionId ?? ""}`;
  for (const m of models) {
    const mine = rows.filter((r) => r.model === m);
    const seeded = mine.filter((r) => r.set === "seeded" && r.before.some((f: { code: string }) => r.expect.includes(f.code))); // defect was detectable
    const fixed = seeded.filter((r) => !r.after.some((f: { code: string }) => r.expect.includes(f.code)));
    const netNew = (r: { before: { code: string; sectionId?: string; severity: string }[]; after: { code: string; sectionId?: string; severity: string }[] }) => { const b = new Set(r.before.map(keyOf)); return r.after.filter((f) => f.severity === "error" && !b.has(keyOf(f))).length; };
    const judged = mine.filter((r) => r.judge && "meanBefore" in r.judge);
    const dm = (rs: typeof judged) => rs.length ? Math.round((rs.reduce((n, r) => n + (r.judge.meanAfter - r.judge.meanBefore), 0) / rs.length) * 100) / 100 : null;
    const calls = mine.flatMap((r) => r.rounds);
    const med = (xs: number[]) => xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null;
    summary[m] = {
      loops: mine.length,
      seeded: { detectable: seeded.length, fixed: fixed.length, fixedPct: seeded.length ? Math.round((fixed.length / seeded.length) * 1000) / 10 : null },
      regressions: { introducedByEditsBeforeGuard: mine.reduce((n, r) => n + r.regressionsIntroduced, 0), loopsWithNetNewErrorsAfterGuard: mine.filter((r) => netNew(r) > 0).length, roundsReverted: calls.filter((c) => c.reverted).length },
      rounds: { total: calls.length, edits: calls.filter((c) => c.kind === "edit").length, noEdit: calls.filter((c) => c.kind !== "edit").length, meanPerLoop: Math.round((calls.length / Math.max(1, mine.length)) * 100) / 100 },
      rubric: { judged: judged.length, meanDeltaAll: dm(judged), meanDeltaSeeded: dm(judged.filter((r) => r.set === "seeded")), meanDeltaReal: dm(judged.filter((r) => r.set === "real")), preferredAfter: judged.filter((r) => r.judge.preferred === "after").length, preferredBefore: judged.filter((r) => r.judge.preferred === "before").length, tie: judged.filter((r) => r.judge.preferred === "tie").length },
      cost: { usdPerLoopMean: Math.round((mine.reduce((n, r) => n + (r.llmUsd ?? 0), 0) / Math.max(1, mine.length)) * 1e5) / 1e5, priceIsEstimate: m !== "gpt-6-luna" },
      latency: { llmMsPerRoundMedian: med(calls.map((c) => c.usage.ms)), llmMsPerRoundMax: Math.max(0, ...calls.map((c) => c.usage.ms)), inTokensPerRoundMean: Math.round(calls.reduce((n, c) => n + c.usage.inputTokens, 0) / Math.max(1, calls.length)), outTokensPerRoundMean: Math.round(calls.reduce((n, c) => n + c.usage.outputTokens, 0) / Math.max(1, calls.length)) },
      errorsBeforeAfter: { before: mine.reduce((n, r) => n + r.before.filter((f: { severity: string }) => f.severity === "error").length, 0), after: mine.reduce((n, r) => n + r.after.filter((f: { severity: string }) => f.severity === "error").length, 0), warningsBefore: mine.reduce((n, r) => n + r.before.filter((f: { severity: string }) => f.severity === "warning").length, 0), warningsAfter: mine.reduce((n, r) => n + r.after.filter((f: { severity: string }) => f.severity === "warning").length, 0) },
    };
  }
  writeFileSync(path.join(OUT, "summary.json"), JSON.stringify({ judgeModel: arg("--judge") ?? previousJudge(), summary }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
}

main().catch((e) => { console.error(e); process.exit(2); });
