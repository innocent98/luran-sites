/**
 * Publish smoke checks (design 5.3). Runs after a version is published and warmed, against the PUBLIC url.
 * Failure means "keep the previous version live" (the publisher acts on `ok`); the owner-triggered "Check my site" runs the
 * same function. Everything that talks to the outside is injected (`SmokeDeps`), so the contract is unit-tested and the
 * pieces that need the backend (widget config, collection submit) plug in when it exists.
 *
 * Checks, in order:
 *  pages_200        every page returns 200, HTML, a <title> and some body
 *  contact_links    every tel:/mailto:/wa.me link on every page is well formed
 *  widget_config    the Luran widget config endpoint answers 200 JSON for the site's tenant (skipped when chat is disabled)
 *  form_submit      a test submission to each collection is accepted, then marked test and removed (skipped until a form target exists)
 *  mobile_budget    bytes / requests / LCP / CLS at 360px stay inside the budget
 */
import { checkContactLink } from "./link-rules";
import type { Budget } from "./analyze";
import { DEFAULT_BUDGET } from "./analyze";
import type { PageMetrics } from "./types";

export type FetchResult = { status: number; contentType: string; body: string; ms: number };
export type FormTarget = { id: string; label: string };
export type WidgetConfig = { apiBase: string; tenantId: string; publicKey: string };

export type SmokeDeps = {
  fetchText(url: string, init?: { headers?: Record<string, string> }): Promise<FetchResult>;
  /** Submit a clearly-marked TEST entry to a collection and clean it up. Omit until the backend exists. */
  submitTestEntry?(target: FormTarget): Promise<{ accepted: boolean; detail?: string }>;
  /** Mobile metrics per page path at 360px (from a real browser run). Omit to skip the budget check. */
  mobileMetrics?(pagePaths: string[]): Promise<Record<string, PageMetrics>>;
};

export type SmokeInput = {
  baseUrl: string;
  pagePaths: string[];
  chat?: { enabled: boolean; tenantId?: string; publicKey?: string; apiBase?: string };
  forms?: FormTarget[];
  budget?: Partial<Budget>;
};

export type SmokeStatus = "pass" | "fail" | "skipped";
export type SmokeCheck = { id: string; status: SmokeStatus; message: string; detail?: unknown; ms: number };
export type SmokeReport = { ok: boolean; checks: SmokeCheck[]; failed: string[]; skipped: string[]; ms: number };

const HREF = /<a\b[^>]*?\bhref\s*=\s*"([^"]*)"/gi;
export const extractHrefs = (html: string): string[] => [...html.matchAll(HREF)].map((m) => m[1].replace(/&amp;/g, "&"));

async function timed(id: string, fn: () => Promise<Omit<SmokeCheck, "id" | "ms">>): Promise<SmokeCheck> {
  const t0 = Date.now();
  try {
    return { id, ...(await fn()), ms: Date.now() - t0 };
  } catch (e) {
    return { id, status: "fail", message: `check crashed: ${(e as Error).message.slice(0, 120)}`, ms: Date.now() - t0 };
  }
}

export function budgetVerdict(metrics: Record<string, PageMetrics>, budget: Budget): { failures: { page: string; what: string; value: number; limit: number }[] } {
  const failures: { page: string; what: string; value: number; limit: number }[] = [];
  for (const [page, m] of Object.entries(metrics)) {
    if (m.transferBytes > budget.transferBytes) failures.push({ page, what: "transferBytes", value: m.transferBytes, limit: budget.transferBytes });
    if (m.requests > budget.requests) failures.push({ page, what: "requests", value: m.requests, limit: budget.requests });
    if (m.cls > budget.clsError) failures.push({ page, what: "cls", value: m.cls, limit: budget.clsError });
    if (m.lcpMs !== null && m.lcpMs > budget.lcpMs) failures.push({ page, what: "lcpMs", value: Math.round(m.lcpMs), limit: budget.lcpMs });
  }
  return { failures };
}

export async function runSmoke(input: SmokeInput, deps: SmokeDeps): Promise<SmokeReport> {
  const t0 = Date.now();
  const budget = { ...DEFAULT_BUDGET, ...input.budget };
  const base = input.baseUrl.replace(/\/$/, "");
  const fetched = new Map<string, FetchResult>();

  const checks: SmokeCheck[] = [];
  checks.push(
    await timed("pages_200", async () => {
      const bad: { path: string; problem: string }[] = [];
      for (const p of input.pagePaths) {
        const r = await deps.fetchText(base + (p.startsWith("/") ? p : `/${p}`)).catch((e: Error) => ({ status: 0, contentType: "", body: "", ms: 0, err: e.message }));
        fetched.set(p, r);
        if (r.status !== 200) bad.push({ path: p, problem: `status ${r.status || "no response"}` });
        else if (!/text\/html/i.test(r.contentType)) bad.push({ path: p, problem: `content-type ${r.contentType || "missing"}` });
        else if (!/<title>[^<]+<\/title>/i.test(r.body)) bad.push({ path: p, problem: "no <title>" });
        else if (r.body.length < 500) bad.push({ path: p, problem: `body only ${r.body.length} bytes` });
      }
      return bad.length ? { status: "fail", message: `${bad.length} of ${input.pagePaths.length} pages are not healthy`, detail: bad } : { status: "pass", message: `${input.pagePaths.length} pages return 200 with a title and content` };
    }),
  );

  checks.push(
    await timed("contact_links", async () => {
      const bad: { path: string; href: string; reason: string }[] = [];
      let seen = 0;
      for (const [p, r] of fetched) {
        for (const href of extractHrefs(r.body)) {
          const v = checkContactLink(href);
          if (!v) continue;
          seen++;
          if (!v.ok) bad.push({ path: p, href, reason: v.reason });
        }
      }
      if (bad.length) return { status: "fail", message: `${bad.length} contact link(s) are malformed`, detail: bad };
      return { status: "pass", message: `${seen} phone, e-mail and WhatsApp link(s) are well formed` };
    }),
  );

  checks.push(
    await timed("widget_config", async () => {
      const chat = input.chat;
      if (!chat?.enabled) return { status: "skipped", message: "chat is disabled for this site" };
      if (!chat.tenantId || !chat.publicKey) return { status: "fail", message: "chat is enabled but the site has no tenant id or public key (the widget would not load)" };
      if (!chat.apiBase) return { status: "skipped", message: "no widget API base configured for this environment" };
      const url = `${chat.apiBase.replace(/\/$/, "")}/api/v1/widget/public/config/${encodeURIComponent(chat.tenantId)}`;
      const r = await deps.fetchText(url, { headers: { "X-API-Key": chat.publicKey } });
      if (r.status !== 200) return { status: "fail", message: `widget config returned ${r.status}`, detail: { url } };
      try {
        JSON.parse(r.body);
      } catch {
        return { status: "fail", message: "widget config is not JSON", detail: { url } };
      }
      return { status: "pass", message: "widget config loads for this tenant" };
    }),
  );

  checks.push(
    await timed("form_submit", async () => {
      const forms = input.forms ?? [];
      if (!forms.length) return { status: "skipped", message: "this site has no collections/forms" };
      if (!deps.submitTestEntry) return { status: "skipped", message: "form submit check is not wired yet (backend collections do not exist); NOT verified" };
      const failures: { form: string; detail?: string }[] = [];
      for (const f of forms) {
        const r = await deps.submitTestEntry(f).catch((e: Error) => ({ accepted: false, detail: e.message.slice(0, 100) }));
        if (!r.accepted) failures.push({ form: f.id, detail: r.detail });
      }
      return failures.length ? { status: "fail", message: `${failures.length} of ${forms.length} forms rejected the test entry`, detail: failures } : { status: "pass", message: `${forms.length} form(s) accepted a test entry` };
    }),
  );

  checks.push(
    await timed("mobile_budget", async () => {
      if (!deps.mobileMetrics) return { status: "skipped", message: "no browser available for the mobile budget check; NOT verified" };
      const metrics = await deps.mobileMetrics(input.pagePaths);
      const { failures } = budgetVerdict(metrics, budget);
      return failures.length ? { status: "fail", message: `${failures.length} budget breach(es) at 360px`, detail: failures } : { status: "pass", message: `all ${Object.keys(metrics).length} page(s) inside the 360px budget` };
    }),
  );

  const failed = checks.filter((c) => c.status === "fail").map((c) => c.id);
  return { ok: failed.length === 0, checks, failed, skipped: checks.filter((c) => c.status === "skipped").map((c) => c.id), ms: Date.now() - t0 };
}
