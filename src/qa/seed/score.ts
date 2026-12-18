/** Scoring for the seeded-defect benchmark. Pure, so the arithmetic is unit-tested. */
import type { Finding } from "../types";
import type { DefectType } from "./defects";

export type SeedResult = {
  site: string;
  defect: string;
  type: DefectType;
  kind: "spec" | "dom";
  status: "ran" | "not-applicable" | "not-manifest" | "render-failed";
  expect: string[];
  shouldBlock: boolean;
  /** Findings with an expected code at warning/error level. */
  hits: Pick<Finding, "code" | "severity" | "sectionId" | "viewports">[];
  detected: boolean;
  /** Any expected-code finding at error level (i.e. the publish gate would stop it). */
  blocked: boolean;
  /** Section the defect lives in vs the section the checker pointed at (null = not comparable). */
  localised: boolean | null;
  /** Findings the injected run has that the clean baseline did not, excluding the expected codes. */
  collateral: Pick<Finding, "code" | "severity" | "sectionId">[];
  durationMs: number;
  note?: string;
};

const key = (f: Pick<Finding, "code" | "sectionId">) => `${f.code}|${f.sectionId ?? ""}`;

export function judge(args: { expect: string[]; shouldBlock: boolean; targetSection?: string; baseline: Finding[]; injected: Finding[] }) {
  const hits = args.injected.filter((f) => args.expect.includes(f.code) && f.severity !== "info");
  const base = new Set(args.baseline.map(key));
  const collateral = args.injected.filter((f) => f.severity !== "info" && !args.expect.includes(f.code) && !base.has(key(f)));
  const withSection = hits.filter((h) => h.sectionId);
  return {
    hits: hits.map((h) => ({ code: h.code, severity: h.severity, sectionId: h.sectionId, viewports: h.viewports })),
    detected: hits.length > 0,
    blocked: hits.some((h) => h.severity === "error"),
    localised: args.targetSection && withSection.length ? withSection.some((h) => h.sectionId === args.targetSection) : null,
    collateral: collateral.map((f) => ({ code: f.code, severity: f.severity, sectionId: f.sectionId })),
  };
}

export type Rate = { n: number; of: number; pct: number };
const rate = (n: number, of: number): Rate => ({ n, of, pct: of ? Math.round((n / of) * 1000) / 10 : 0 });

export function summarise(results: SeedResult[]) {
  const ran = results.filter((r) => r.status === "ran");
  const by = <K extends string>(pick: (r: SeedResult) => K) => {
    const out: Record<string, { detected: Rate; blocked: Rate; localised: Rate; shouldBlockButDidNot: number }> = {};
    for (const k of new Set(ran.map(pick))) {
      const rs = ran.filter((r) => pick(r) === k);
      const loc = rs.filter((r) => r.localised !== null);
      const mustBlock = rs.filter((r) => r.shouldBlock);
      out[k] = {
        detected: rate(rs.filter((r) => r.detected).length, rs.length),
        blocked: rate(mustBlock.filter((r) => r.blocked).length, mustBlock.length),
        localised: rate(loc.filter((r) => r.localised).length, loc.length),
        shouldBlockButDidNot: mustBlock.filter((r) => !r.blocked).length,
      };
    }
    return out;
  };
  const mustBlock = ran.filter((r) => r.shouldBlock);
  return {
    injected: results.length,
    ran: ran.length,
    notApplicable: results.filter((r) => r.status === "not-applicable").length,
    notManifest: results.filter((r) => r.status === "not-manifest").length,
    renderFailed: results.filter((r) => r.status === "render-failed").length,
    detected: rate(ran.filter((r) => r.detected).length, ran.length),
    blockedWhereRequired: rate(mustBlock.filter((r) => r.blocked).length, mustBlock.length),
    specLevelDetected: rate(ran.filter((r) => r.kind === "spec" && r.detected).length, ran.filter((r) => r.kind === "spec").length),
    domLevelDetected: rate(ran.filter((r) => r.kind === "dom" && r.detected).length, ran.filter((r) => r.kind === "dom").length),
    collateralErrors: ran.reduce((n, r) => n + r.collateral.filter((c) => c.severity === "error").length, 0),
    runsWithCollateral: ran.filter((r) => r.collateral.length > 0).length,
    byType: by((r) => r.type),
    byDefect: by((r) => r.defect),
    bySite: by((r) => r.site),
  };
}

/** False positives on the CLEAN originals: error-level findings are blocking false positives unless adjudicated real. */
export function cleanSummary(clean: { site: string; findings: Finding[]; durationMs: number }[]) {
  const all = clean.flatMap((c) => c.findings.map((f) => ({ site: c.site, ...f })));
  const count = (s: string) => all.filter((f) => f.severity === s).length;
  const codes: Record<string, number> = {};
  for (const f of all) if (f.severity !== "info") codes[`${f.severity}:${f.code}`] = (codes[`${f.severity}:${f.code}`] ?? 0) + 1;
  return {
    sites: clean.length,
    sitesBlocked: clean.filter((c) => c.findings.some((f) => f.severity === "error")).length,
    errors: count("error"),
    warnings: count("warning"),
    info: count("info"),
    byCode: codes,
  };
}
