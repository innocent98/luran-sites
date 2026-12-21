import type { Finding, QaReport, Severity } from "./types";

const ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/** Same problem seen at several viewports becomes one finding listing them. */
export function mergeFindings(all: Finding[]): Finding[] {
  const by = new Map<string, Finding>();
  for (const f of all) {
    // `detail.blocked` keeps two different CSP violations on one page apart (they have no selector); other findings have none
    const key = [f.code, f.page ?? "", f.sectionId ?? "", f.selector ?? "", f.severity, String(f.detail?.blocked ?? "")].join("|");
    const hit = by.get(key);
    if (!hit) by.set(key, { ...f, viewports: [...f.viewports] });
    else for (const v of f.viewports) if (!hit.viewports.includes(v)) hit.viewports.push(v);
  }
  return [...by.values()]
    .map((f) => ({ ...f, viewports: [...f.viewports].sort((a, b) => a - b) }))
    .sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.code.localeCompare(b.code) || (a.sectionId ?? "").localeCompare(b.sectionId ?? ""));
}

export function summarize(findings: Finding[]): QaReport["summary"] {
  return {
    errors: findings.filter((f) => f.severity === "error").length,
    warnings: findings.filter((f) => f.severity === "warning").length,
    info: findings.filter((f) => f.severity === "info").length,
  };
}

/** The publish gate: any error-level finding blocks. Warnings are shown to the owner, never block. */
export function isBlocked(findings: Finding[]): boolean {
  return findings.some((f) => f.severity === "error");
}
