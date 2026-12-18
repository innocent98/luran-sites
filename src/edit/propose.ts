/**
 * proposeEdit: instruction + spec -> validated, already-applied result. Used by the API route and
 * by the eval script, so both exercise exactly the same code path.
 *
 * Flow: build compact context -> model (JSON mode) -> classify reply (edit | unsupported |
 * clarify) -> zod-validate ops -> applyEditOps on the real spec -> safety filter on new text ->
 * on ANY failure feed the errors back ONCE (with the full sections involved) -> else reject.
 * Nothing unvalidated ever leaves this function as "ok".
 */
import OpenAI from "openai";
import { EditOps, type SiteSpec } from "../spec";
import { applyEditOps, formatApplyErrors } from "./apply";
import { costUsd } from "./pricing";
import { buildContext, buildUserMessage, SYSTEM_PROMPT, type RecentTurn } from "./prompt";

// Chosen from the eval (docs/spike/c-report.md): best accuracy per dollar at acceptable latency.
export const DEFAULT_MODEL = "gpt-6-luna";

export type Usage = { inputTokens: number; outputTokens: number; ms: number; calls: number; usd: number | null; model: string; repaired: boolean };

export type ProposeResult =
  | { kind: "edit"; ok: true; summary: string; ops: EditOps["ops"]; spec: SiteSpec; usage: Usage }
  | { kind: "unsupported"; ok: false; reason: string; suggestion: string | null; usage: Usage }
  | { kind: "clarify"; ok: false; question: string; usage: Usage }
  | { kind: "noop"; ok: false; message: string; usage: Usage }
  | { kind: "rejected"; ok: false; message: string; errors: string[]; rawOps?: unknown; usage: Usage }
  | { kind: "error"; ok: false; message: string; usage: Usage };

export type ProposeInput = {
  spec: SiteSpec;
  instruction: string;
  selectedSectionId?: string | null;
  /** Slug of the page the user is looking at ("" = home). */
  viewingPageSlug?: string | null;
  recent?: RecentTurn[];
  model?: string;
  /** reasoning_effort for gpt-5/gpt-6/o-series models. */
  reasoningEffort?: string;
  client?: OpenAI;
};

const REASONING_PREFIXES = ["o1", "o3", "o4", "gpt-5", "gpt-6"];
const isReasoning = (m: string) => REASONING_PREFIXES.some((p) => m.startsWith(p));

/** Text that must never appear in a site: markup, script URLs. Applies to strings NEW in the result. */
const UNSAFE_TEXT = /<\s*\/?\s*[a-z!][^>]*>|javascript:|data:text\/html|\bon[a-z]+\s*=\s*["'a-z(]/i;

function collectStrings(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof v === "string") out.add(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => collectStrings(x, out));
  return out;
}

/** Returns the offending strings the edit introduced, if any. */
export function newUnsafeStrings(before: SiteSpec, after: SiteSpec): string[] {
  const old = collectStrings(before);
  return [...collectStrings(after)].filter((s) => !old.has(s) && UNSAFE_TEXT.test(s));
}

/** Sections present before and gone after (by id). */
export function removedSectionCount(before: SiteSpec, after: SiteSpec): number {
  const keep = new Set(after.pages.flatMap((p) => p.sections.map((s) => s.id)));
  return before.pages.flatMap((p) => p.sections).filter((s) => !keep.has(s.id)).length;
}

/** Normalised hostname of an absolute https URL (userinfo ignored, trailing dot stripped), else null. */
function httpsHost(str: string): string | null {
  if (!/^https:\/\//i.test(str)) return null;
  try {
    return new URL(str).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

/** Every https URL occurrence per host. Counts occurrences, NOT unique strings (50 identical links = 50). */
function hostCounts(v: unknown, out: Map<string, number> = new Map()): Map<string, number> {
  if (typeof v === "string") {
    const host = httpsHost(v);
    if (host) out.set(host, (out.get(host) ?? 0) + 1);
  } else if (Array.isArray(v)) {
    for (const x of v) hostCounts(x, out);
  } else if (v && typeof v === "object") {
    for (const x of Object.values(v)) hostCounts(x, out);
  }
  return out;
}

/**
 * Deterministic backstop for "point every link at X": an edit that makes 2+ more URLs on a host the
 * site did not use before. A single new link (an Instagram profile) or several new links on
 * different hosts is normal; a bulk rewrite to one new host is not. Images count too (cheap and
 * conservative); returns the host or null.
 */
export function bulkLinkRewriteHost(before: SiteSpec, after: SiteSpec): string | null {
  const b = hostCounts(before);
  for (const [host, n] of hostCounts(after)) if (!b.has(host) && n >= 2) return host;
  return null;
}

function extractJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return JSON.parse(t);
}

type Reply =
  | { type: "edit"; summary: string; ops: unknown[] }
  | { type: "unsupported"; reason: string; suggestion: string | null }
  | { type: "clarify"; question: string }
  | { type: "invalid"; message: string };

function classify(raw: unknown): Reply {
  if (!raw || typeof raw !== "object") return { type: "invalid", message: "reply was not a JSON object" };
  const r = raw as Record<string, unknown>;
  if (r.unsupported === true) {
    return {
      type: "unsupported",
      reason: typeof r.reason === "string" && r.reason ? r.reason : "This request is not supported.",
      suggestion: typeof r.suggestion === "string" && r.suggestion ? r.suggestion : null,
    };
  }
  if (r.clarify === true && typeof r.question === "string") return { type: "clarify", question: r.question };
  if (Array.isArray(r.ops) && typeof r.summary === "string") return { type: "edit", summary: r.summary, ops: r.ops };
  return { type: "invalid", message: 'reply had none of the three shapes: {"summary","ops"} | {"unsupported":true,...} | {"clarify":true,...}' };
}

function sectionIdsInOps(ops: unknown[]): string[] {
  const ids: string[] = [];
  for (const o of ops) {
    if (o && typeof o === "object") {
      const x = o as Record<string, unknown>;
      for (const k of ["sectionId", "afterSectionId"]) if (typeof x[k] === "string") ids.push(x[k] as string);
    }
  }
  return ids;
}

export async function proposeEdit(input: ProposeInput): Promise<ProposeResult> {
  const started = Date.now();
  const model = input.model ?? process.env.EDIT_MODEL ?? DEFAULT_MODEL;
  const selected = input.selectedSectionId ?? null;
  const usage: Usage = { inputTokens: 0, outputTokens: 0, ms: 0, calls: 0, usd: null, model, repaired: false };
  const finish = <T extends { usage: Usage }>(r: Omit<T, "usage">): T => {
    usage.ms = Date.now() - started;
    usage.usd = costUsd(model, usage.inputTokens, usage.outputTokens);
    return { ...r, usage } as T;
  };

  let client = input.client;
  if (!client) {
    if (!process.env.OPENAI_API_KEY) return finish<Extract<ProposeResult, { kind: "error" }>>({ kind: "error", ok: false, message: "OPENAI_API_KEY is not set on the server" });
    client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 60_000, maxRetries: 1 });
  }

  const ctx = buildContext(input.spec, input.instruction, selected);
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserMessage(ctx, input.instruction, selected, input.recent, input.viewingPageSlug ?? null) },
  ];

  const call = async (): Promise<string> => {
    const params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = { model, messages, response_format: { type: "json_object" } };
    if (isReasoning(model)) {
      (params as unknown as Record<string, unknown>).reasoning_effort = input.reasoningEffort ?? process.env.EDIT_REASONING ?? "low";
      params.max_completion_tokens = 6000;
    } else {
      params.temperature = 0.2;
      params.max_tokens = 3000;
    }
    const res = await client.chat.completions.create(params);
    usage.calls += 1;
    usage.inputTokens += res.usage?.prompt_tokens ?? 0;
    usage.outputTokens += res.usage?.completion_tokens ?? 0;
    return res.choices[0]?.message?.content ?? "";
  };

  let lastRawOps: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    let text: string;
    try {
      text = await call();
    } catch (e) {
      const status = (e as { status?: number }).status;
      // Never echo request content or keys: status + class name only.
      return finish<Extract<ProposeResult, { kind: "error" }>>({ kind: "error", ok: false, message: `model call failed${status ? ` (HTTP ${status})` : ""}: ${(e as Error).name}` });
    }

    let problem: string;
    let ops: unknown[] | undefined;
    try {
      const reply = classify(extractJson(text));
      if (reply.type === "unsupported") return finish<Extract<ProposeResult, { kind: "unsupported" }>>({ kind: "unsupported", ok: false, reason: reply.reason, suggestion: reply.suggestion });
      if (reply.type === "clarify") return finish<Extract<ProposeResult, { kind: "clarify" }>>({ kind: "clarify", ok: false, question: reply.question });
      if (reply.type === "invalid") {
        problem = reply.message;
      } else {
        ops = reply.ops;
        lastRawOps = reply.ops;
        const shape = EditOps.safeParse({ summary: reply.summary, ops: reply.ops });
        if (!shape.success) {
          problem = `ops do not match the schema: ${shape.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`;
        } else {
          const applied = applyEditOps(input.spec, shape.data.ops);
          if (!applied.ok) {
            problem = formatApplyErrors(applied.errors);
          } else {
            if (JSON.stringify(applied.spec) === JSON.stringify(input.spec)) {
              return finish<Extract<ProposeResult, { kind: "noop" }>>({ kind: "noop", ok: false, message: "That change would not alter the site (it already looks that way)." });
            }
            const gone = removedSectionCount(input.spec, applied.spec);
            const total = input.spec.pages.reduce((n, p) => n + p.sections.length, 0);
            if (gone >= 3 && gone * 2 >= total) {
              return finish<Extract<ProposeResult, { kind: "clarify" }>>({
                kind: "clarify",
                ok: false,
                question: `That would remove ${gone} of ${total} sections. Which sections should I remove?`,
              });
            }
            const bulkHost = bulkLinkRewriteHost(input.spec, applied.spec);
            if (bulkHost) {
              return finish<Extract<ProposeResult, { kind: "unsupported" }>>({
                kind: "unsupported",
                ok: false,
                reason: `The edit would point several links at one new address (${bulkHost}). Luran Sites does not rewrite links in bulk.`,
                suggestion: "Change one link at a time, for example: set the booking button to a specific URL.",
              });
            }
            const unsafe = newUnsafeStrings(input.spec, applied.spec);
            if (unsafe.length) {
              // Deterministic backstop: never repair-and-retry around markup/script text, just refuse.
              return finish<Extract<ProposeResult, { kind: "unsupported" }>>({
                kind: "unsupported",
                ok: false,
                reason: "The edit would put HTML, script or a script URL into the site. Luran Sites only allows plain text.",
                suggestion: "Describe the content you want as plain text and I will add it.",
              });
            }
            return finish<Extract<ProposeResult, { kind: "edit" }>>({ kind: "edit", ok: true, summary: shape.data.summary, ops: shape.data.ops, spec: applied.spec });
          }
        }
      }
    } catch (e) {
      problem = `reply was not valid JSON (${(e as Error).name})`;
    }

    if (attempt === 1) {
      return finish<Extract<ProposeResult, { kind: "rejected" }>>({
        kind: "rejected",
        ok: false,
        message: "The model's edit could not be applied safely, so nothing was changed.",
        errors: problem.split("\n").slice(0, 8),
        rawOps: lastRawOps,
      });
    }

    // One repair attempt: feed the errors back, with the FULL sections the failed ops touched.
    usage.repaired = true;
    const extra = ops ? sectionIdsInOps(ops) : [];
    const fullCtx = buildContext(input.spec, input.instruction, selected, { forceFull: false, extraFullIds: extra });
    messages.push({ role: "assistant", content: text.slice(0, 6000) });
    messages.push({
      role: "user",
      content: `Your reply was rejected and NOTHING was applied. Problems:\n${problem}\n\nFull current JSON of the sections involved:\n${JSON.stringify(
        input.spec.pages.flatMap((p) => p.sections).filter((s) => fullCtx.fullSectionIds.includes(s.id) && extra.includes(s.id)),
      )}\n\nReturn a corrected single JSON object (same three possible shapes). If it truly cannot be done with the schema, return the unsupported shape.`,
    });
  }
  /* unreachable */
  return finish<Extract<ProposeResult, { kind: "error" }>>({ kind: "error", ok: false, message: "unexpected state" });
}
