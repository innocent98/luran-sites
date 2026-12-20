/**
 * Fail-closed boot check for the production renderer (docs/runbook/renderer-staging.md, "Config contract").
 *
 * In a production build the renderer refuses to START when a setting it cannot run safely without is missing, still a
 * placeholder, or switches on a development-only behaviour. A renderer that boots with a guessable key, the demo
 * widget, the local mock API or an unset client-IP header does not fail loudly later: it serves, and quietly leaks or
 * mis-limits. So the failure is made loud and early, at process start, and names the VARIABLE and the rule broken.
 * It never prints a value (these are secrets).
 *
 * Wired in `src/instrumentation.ts`. It does not run during `next build` (the image is built without secrets) or in
 * development and test.
 */
import { isFrameAncestorList } from "../api/security-headers";

export type Env = Record<string, string | undefined>;
export type EnvProblem = { name: string; rule: string };
export type EnvReport = { problems: EnvProblem[]; warnings: EnvProblem[] };

/** Smallest acceptable secret: `openssl rand -hex 32` is 64 characters; the API itself refuses renderer keys under 32. */
export const MIN_SECRET_LENGTH = 32;

// Words that only appear in a value somebody has not filled in yet, or in a value copied from docs, mocks or tests.
const PLACEHOLDER = /change[-_ ]?me|placeholder|replace[-_ ]?me|your[-_ ]|xxxx|dummy|example|s3cret|mock[-_]|test[-_]?(key|secret|token)|<.*>|\$\{.*\}|todo|fixme/i;
const HOST_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "::1"]);

const on = (v: string | undefined) => v?.trim() === "1";
const isLoopbackName = (h: string) => LOOPBACK_NAMES.has(h) || h.endsWith(".localhost");

function secretProblem(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return "is not set";
  if (v.length < MIN_SECRET_LENGTH) return `is shorter than ${MIN_SECRET_LENGTH} characters (generate one with: openssl rand -hex 32)`;
  if (PLACEHOLDER.test(v)) return "looks like a placeholder or a documentation/mock value";
  if (new Set(v).size < 8) return "has too little variety to be a random secret";
  return null;
}

/**
 * `LURAN_LOCAL_VERIFY=1` together with an EXPLICIT loopback `SITES_DOMAIN` (localhost, 127.0.0.1, *.localhost) is the one documented way
 * to run a production build on a laptop. An unset SITES_DOMAIN does not count: a deployment that lost its settings must be refused, not
 * mistaken for a laptop.
 */
function localVerify(env: Env): boolean {
  const domain = (env.SITES_DOMAIN ?? "").trim().toLowerCase();
  return on(env.LURAN_LOCAL_VERIFY) && domain !== "" && isLoopbackName(domain);
}

/** The sites domain must never be (a subdomain of) beyrictech.com: decision 2026-12-18, tenant sites never live there. */
const FORBIDDEN_SITES_DOMAIN = /(^|\.)beyrictech\.com$/;

export function checkProductionEnv(env: Env): EnvReport {
  const problems: EnvProblem[] = [];
  const warnings: EnvProblem[] = [];
  const bad = (name: string, rule: string) => problems.push({ name, rule });
  const warn = (name: string, rule: string) => warnings.push({ name, rule });

  // --- where the data comes from ---------------------------------------------------------------------------------
  const source = (env.SITES_SOURCE ?? "").trim();
  if (source && source !== "api") bad("SITES_SOURCE", 'must be unset or "api" (disk mode reads sites/*.json and is for the local editor only)');

  const base = (env.LURAN_API_BASE ?? "").trim();
  if (!base) bad("LURAN_API_BASE", "is not set (without it the renderer would fall back to local disk or the mock API)");
  else {
    let u: URL | null = null;
    try {
      u = new URL(base);
    } catch {
      /* reported below */
    }
    if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) bad("LURAN_API_BASE", "must be an http(s) URL");
    else {
      if (u.username || u.password) bad("LURAN_API_BASE", "must not carry credentials");
      if (isLoopbackName(u.hostname)) bad("LURAN_API_BASE", "points at this machine (loopback), which is the mock API or nothing");
      if (!/\/api\/v\d+$/.test(u.pathname.replace(/\/+$/, ""))) bad("LURAN_API_BASE", "must end with /api/v1 (see docs/public-api.md section 0)");
      if (u.search || u.hash) bad("LURAN_API_BASE", "must not carry a query or fragment");
    }
  }

  // --- secrets ---------------------------------------------------------------------------------------------------
  const keyProblem = secretProblem(env.RENDERER_KEY);
  if (keyProblem) bad("RENDERER_KEY", keyProblem);
  const secretProblemText = secretProblem(env.REVALIDATE_SECRET);
  if (secretProblemText) bad("REVALIDATE_SECRET", secretProblemText);
  else if (env.REVALIDATE_SECRET?.trim() === env.RENDERER_KEY?.trim()) bad("REVALIDATE_SECRET", "must differ from RENDERER_KEY (two directions, two secrets)");

  // --- who we are ------------------------------------------------------------------------------------------------
  const domain = (env.SITES_DOMAIN ?? "").trim().toLowerCase();
  if (!domain) bad("SITES_DOMAIN", "is not set");
  else if (!HOST_RE.test(domain)) bad("SITES_DOMAIN", "must be a bare hostname with at least one dot: no scheme, port, path or wildcard");
  else if (isLoopbackName(domain)) bad("SITES_DOMAIN", "is a loopback name");
  else if (FORBIDDEN_SITES_DOMAIN.test(domain)) bad("SITES_DOMAIN", "must not be beyrictech.com or a subdomain of it (tenant sites never live there)");

  // --- the visitor's real IP -------------------------------------------------------------------------------------
  const ipHeader = (env.RENDERER_CLIENT_IP_HEADER ?? "").trim();
  if (!ipHeader) bad("RENDERER_CLIENT_IP_HEADER", "is not set (form submissions would answer 503; name the header your edge overwrites, e.g. x-real-ip)");
  else if (!/^[A-Za-z0-9-]{1,60}$/.test(ipHeader)) bad("RENDERER_CLIENT_IP_HEADER", "must be a plain header name (letters, digits, hyphen)");
  else if (/^x-luran-/i.test(ipHeader) || /^x-renderer-key$/i.test(ipHeader)) bad("RENDERER_CLIENT_IP_HEADER", "must not be one of the renderer-to-API headers");

  // --- development behaviour that must never be on --------------------------------------------------------------
  if (on(env.PREVIEW_ALLOW_UNSIGNED)) bad("PREVIEW_ALLOW_UNSIGNED", "must not be set: unsigned previews are for the local harness only");
  if (on(env.SITES_INSECURE_ORIGIN)) bad("SITES_INSECURE_ORIGIN", "must not be set: it drops upgrade-insecure-requests and builds http:// URLs");
  if (on(env.LURAN_ALLOW_DEMO_WIDGET)) bad("LURAN_ALLOW_DEMO_WIDGET", "must not be set: it lets a site without chat credentials fall back to the demo widget");
  if (on(env.EDITOR_ENABLED)) bad("EDITOR_ENABLED", "must not be set: the editor harness reads and writes local files and spends model credit");
  if ((env.EDITOR_TOKEN ?? "").trim()) bad("EDITOR_TOKEN", "must not be set in a deployed renderer");

  // --- degraded but safe: say so once ----------------------------------------------------------------------------
  if (!(env.PREVIEW_PUBLIC_KEY ?? "").trim() && !(env.PREVIEW_PUBLIC_KEYS ?? "").trim()) warn("PREVIEW_PUBLIC_KEY", "is not set: the editor preview iframe will not authenticate (published sites are unaffected)");
  const frameAncestors = (env.PREVIEW_FRAME_ANCESTORS ?? "").trim();
  if (frameAncestors && !isFrameAncestorList(frameAncestors, true)) bad("PREVIEW_FRAME_ANCESTORS", "must be a list of https origins separated by single spaces (no path, wildcard, quote, semicolon or comma)");
  if (!frameAncestors) warn("PREVIEW_FRAME_ANCESTORS", "is not set: previews cannot be framed by anyone (safe; set it to the dashboard origin to use the editor)");
  const widgetOrigins = (env.LURAN_WIDGET_ORIGINS ?? "").trim();
  if (widgetOrigins && widgetOrigins.split(/\s+/).some((o) => !/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(o))) warn("LURAN_WIDGET_ORIGINS", "has an entry that is not an https origin; it is dropped from the CSP");

  return { problems, warnings };
}

/** Throws (names and rules only, never values) when a production boot is unsafe. No-op outside production and during the build. */
export function assertBootEnv(env: Env = process.env, log: (line: string) => void = (l) => console.error(l)): void {
  if (env.NODE_ENV !== "production") return;
  if (env.NEXT_PHASE === "phase-production-build") return; // the image is built without secrets
  if (localVerify(env)) {
    log("[luran-sites] LOCAL VERIFY MODE (LURAN_LOCAL_VERIFY=1, SITES_DOMAIN is a loopback name): the production boot checks are OFF. Never set LURAN_LOCAL_VERIFY on a deployed instance.");
    return;
  }
  const { problems, warnings } = checkProductionEnv(env);
  for (const w of warnings) log(`[luran-sites] warning: ${w.name} ${w.rule}`);
  if (problems.length === 0) return;
  const lines = problems.map((p) => `  - ${p.name} ${p.rule}`);
  throw new Error(`Refusing to start: ${problems.length} unsafe or missing setting(s):\n${lines.join("\n")}\nSee docs/runbook/renderer-staging.md (Config contract).`);
}
