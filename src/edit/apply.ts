/**
 * applyEditOps: the pure edit engine.
 *
 * Guarantees:
 *  - Pure: never mutates the input spec; returns a fresh, zod-parsed copy.
 *  - Atomic: ops are applied to a private clone; ANY failure (bad op, unknown id, invalid merged
 *    section, whole-site validation) returns { ok:false } and the caller keeps the original.
 *  - Addressed by id, never by array index.
 *  - Strict about the model's mistakes: unknown property names are errors (zod would otherwise
 *    silently strip them and report a phantom success), `id`/`type` can never change.
 *  - The WHOLE result is re-validated with `SiteSpec` (unique ids, nav consistency, ...), and no
 *    op may leave a NEW dangling `anchor` action behind.
 *
 * Conventions for models/UI: in `props`/`meta`/`contact`/`footer`/`chat`, a `null` value clears
 * that (optional) field. Arrays are always replaced whole, never merged.
 *
 * Relative imports only so this file also runs under plain `tsx`/node:test.
 */
import { EditOp, Section, validateSiteSpec, type SiteSpec } from "../spec";

/**
 * Stable error codes (pinned by fixtures/contract/ops; backends reimplement them):
 *  no_ops, malformed_op, unknown_field, section_not_found, page_not_found, after_section_not_found,
 *  immutable_field, invalid_section, last_section, self_move, home_page_protected, dangling_anchor,
 * plus every contract code from `src/spec/errors.ts` for whole-spec failures after the ops ran
 * (e.g. nav_target_missing, duplicate_section_id, unsafe_url).
 */
export type ApplyError = {
  code: string;
  /** Index into the ops array, or null for a whole-spec validation failure after all ops ran. */
  opIndex: number | null;
  message: string;
  /** Zod-style path into the spec when known (whole-spec failures). */
  path?: string;
};

export type ApplyResult = { ok: true; spec: SiteSpec } | { ok: false; errors: ApplyError[] };

type Json = Record<string, unknown>;

class OpError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const fail = (code: string, msg: string): never => {
  throw new OpError(code, msg);
};

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Keys a section type accepts, taken from the zod schema so it can never drift. */
const SECTION_KEYS: Record<string, Set<string>> = Object.fromEntries(
  Section.options.map((o) => [o.shape.type.value as string, new Set(Object.keys(o.shape))]),
);
const THEME_KEYS = new Set(["style", "fonts", "palette", "radius", "density", "buttons", "motion"]);
const PALETTE_KEYS = new Set(["primary", "accent", "background", "surface", "text", "muted"]);
const META_KEYS = new Set(["name", "tagline", "description", "locale", "currency", "logo"]);
const CONTACT_KEYS = new Set(["whatsapp", "phone", "email", "address", "hours", "social"]);
const FOOTER_KEYS = new Set(["note", "showPoweredBy"]);
const CHAT_KEYS = new Set(["enabled", "tenantId", "publicKey", "greeting"]);

function assertKnown(obj: Json, allowed: Set<string>, what: string) {
  const bad = Object.keys(obj).filter((k) => !allowed.has(k));
  if (bad.length) fail("unknown_field", `${what}: unknown field(s) ${bad.map((b) => `"${b}"`).join(", ")}. Allowed: ${[...allowed].join(", ")}`);
}

/** Shallow-merge `patch` onto `target`; `null` deletes the key. */
function mergeInto(target: Json, patch: Json) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete target[k];
    else target[k] = v;
  }
}

type Located = { pageIndex: number; sectionIndex: number };

function locate(draft: Json, sectionId: string): Located {
  const pages = draft.pages as Json[];
  for (let pi = 0; pi < pages.length; pi++) {
    const secs = pages[pi].sections as Json[];
    const si = secs.findIndex((s) => s.id === sectionId);
    if (si >= 0) return { pageIndex: pi, sectionIndex: si };
  }
  return fail("section_not_found", `no section with id "${sectionId}"`);
}

function findPage(draft: Json, pageId: string): Json {
  const p = (draft.pages as Json[]).find((x) => x.id === pageId);
  return p ?? fail("page_not_found", `no page with id "${pageId}"`);
}

/** Insert index inside `secs` for "after <id>" (null = at the start). */
function insertIndex(secs: Json[], afterSectionId: string | null): number {
  if (afterSectionId === null) return 0;
  const i = secs.findIndex((s) => s.id === afterSectionId);
  if (i < 0) fail("after_section_not_found", `afterSectionId "${afterSectionId}" is not on that page`);
  return i + 1;
}

function applyOne(draft: Json, op: EditOp) {
  switch (op.op) {
    case "update_section": {
      const { pageIndex, sectionIndex } = locate(draft, op.sectionId);
      const sec = ((draft.pages as Json[])[pageIndex].sections as Json[])[sectionIndex];
      const props = { ...op.props };
      for (const k of ["id", "type"] as const) {
        if (k in props) {
          if (props[k] !== sec[k]) fail("immutable_field", `"${k}" of a section can never be changed (section "${op.sectionId}")`);
          delete props[k];
        }
      }
      assertKnown(props, SECTION_KEYS[sec.type as string], `section "${op.sectionId}" (${sec.type})`);
      const merged = { ...sec };
      mergeInto(merged, props);
      const parsed = Section.safeParse(merged);
      if (!parsed.success) {
        fail("invalid_section", `section "${op.sectionId}" would be invalid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
      } else {
        ((draft.pages as Json[])[pageIndex].sections as Json[])[sectionIndex] = parsed.data as unknown as Json;
      }
      return;
    }
    case "add_section": {
      const page = findPage(draft, op.pageId);
      const secs = page.sections as Json[];
      const at = insertIndex(secs, op.afterSectionId);
      secs.splice(at, 0, op.section as unknown as Json);
      return;
    }
    case "remove_section": {
      const { pageIndex, sectionIndex } = locate(draft, op.sectionId);
      const secs = (draft.pages as Json[])[pageIndex].sections as Json[];
      if (secs.length === 1) fail("last_section", `cannot remove "${op.sectionId}": a page needs at least one section`);
      secs.splice(sectionIndex, 1);
      return;
    }
    case "move_section": {
      const from = locate(draft, op.sectionId);
      if (op.afterSectionId === op.sectionId) fail("self_move", "a section cannot be moved after itself");
      const fromSecs = (draft.pages as Json[])[from.pageIndex].sections as Json[];
      const [sec] = fromSecs.splice(from.sectionIndex, 1);
      if (op.afterSectionId === null) {
        fromSecs.unshift(sec);
        return;
      }
      const to = locate(draft, op.afterSectionId);
      const toSecs = (draft.pages as Json[])[to.pageIndex].sections as Json[];
      const idx = toSecs.findIndex((s) => s.id === op.afterSectionId);
      toSecs.splice(idx + 1, 0, sec);
      return;
    }
    case "set_theme": {
      const raw = op.theme as Json;
      assertKnown(raw, THEME_KEYS, "theme");
      const theme = draft.theme as Json;
      const { palette, ...rest } = raw;
      Object.assign(theme, rest);
      if (palette !== undefined) theme.palette = { ...(theme.palette as Json), ...(palette as Json) };
      return;
    }
    case "set_theme_palette": {
      assertKnown(op.palette as Json, PALETTE_KEYS, "palette");
      const theme = draft.theme as Json;
      theme.palette = { ...(theme.palette as Json), ...op.palette };
      return;
    }
    case "update_meta": {
      assertKnown(op.meta, META_KEYS, "meta");
      mergeInto(draft.meta as Json, op.meta);
      return;
    }
    case "set_header_cta": {
      if (op.cta === null) delete draft.headerCta;
      else draft.headerCta = op.cta;
      return;
    }
    case "update_site": {
      if (op.contact) {
        assertKnown(op.contact, CONTACT_KEYS, "contact");
        mergeInto(draft.contact as Json, op.contact);
      }
      if (op.footer) {
        assertKnown(op.footer, FOOTER_KEYS, "footer");
        mergeInto(draft.footer as Json, op.footer);
      }
      if (op.chat) {
        assertKnown(op.chat, CHAT_KEYS, "chat");
        mergeInto(draft.chat as Json, op.chat);
      }
      if (op.nav) draft.nav = op.nav;
      return;
    }
    case "add_page": {
      (draft.pages as Json[]).push(op.page as unknown as Json);
      return;
    }
    case "remove_page": {
      const pages = draft.pages as Json[];
      const i = pages.findIndex((p) => p.id === op.pageId);
      if (i < 0) fail("page_not_found", `no page with id "${op.pageId}"`);
      if (pages[i].slug === "") fail("home_page_protected", "the home page cannot be removed");
      const [removed] = pages.splice(i, 1);
      // Keep nav consistent: drop entries that pointed at the removed page.
      draft.nav = (draft.nav as Json[]).filter((n) => n.pageSlug !== removed.slug);
      return;
    }
  }
}

/** Every `{kind:"anchor", sectionId}` target in the spec. */
function anchorTargets(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => anchorTargets(x, out));
  else if (isObj(v)) {
    if (v.kind === "anchor" && typeof v.sectionId === "string") out.add(v.sectionId);
    Object.values(v).forEach((x) => anchorTargets(x, out));
  }
  return out;
}

function sectionIds(spec: { pages: { sections: { id: string }[] }[] }): Set<string> {
  return new Set(spec.pages.flatMap((p) => p.sections.map((s) => s.id)));
}

export function applyEditOps(spec: SiteSpec, ops: readonly unknown[]): ApplyResult {
  const draft = structuredClone(spec) as unknown as Json;
  const errors: ApplyError[] = [];

  if (ops.length === 0) return { ok: false, errors: [{ code: "no_ops", opIndex: null, message: "no ops given" }] };

  for (let i = 0; i < ops.length; i++) {
    // Zod strips unknown keys, so reject typos in theme keys on the RAW op first.
    const raw = ops[i];
    if (isObj(raw)) {
      try {
        if (raw.op === "set_theme" && isObj(raw.theme)) {
          assertKnown(raw.theme, THEME_KEYS, "theme");
          if (isObj(raw.theme.palette)) assertKnown(raw.theme.palette, PALETTE_KEYS, "palette");
        }
        if (raw.op === "set_theme_palette" && isObj(raw.palette)) assertKnown(raw.palette, PALETTE_KEYS, "palette");
      } catch (e) {
        if (e instanceof OpError) return { ok: false, errors: [{ code: e.code, opIndex: i, message: `${String(raw.op)}: ${e.message}` }] };
        throw e;
      }
    }
    const parsed = EditOp.safeParse(ops[i]);
    if (!parsed.success) {
      const opName = isObj(ops[i]) ? String((ops[i] as Json).op) : "?";
      errors.push({
        code: "malformed_op",
        opIndex: i,
        message: `malformed "${opName}" op: ${parsed.error.issues.map((x) => `${x.path.join(".") || "(root)"}: ${x.message}`).join("; ")}`,
      });
      return { ok: false, errors };
    }
    try {
      applyOne(draft, parsed.data);
    } catch (e) {
      if (e instanceof OpError) {
        errors.push({ code: e.code, opIndex: i, message: `${parsed.data.op}: ${e.message}` });
        return { ok: false, errors };
      }
      throw e;
    }
  }

  const result = validateSiteSpec(draft);
  if (!result.ok) {
    return { ok: false, errors: result.errors.map((x) => ({ code: x.code, opIndex: null, message: x.message, path: x.path })) };
  }

  // No op may introduce a NEW dangling anchor (pre-existing ones are not our problem).
  const before = anchorTargets(spec);
  const idsBefore = sectionIds(spec);
  const idsAfter = sectionIds(result.spec);
  const dangling = [...anchorTargets(result.spec)].filter((t) => !idsAfter.has(t) && (!before.has(t) || idsBefore.has(t)));
  if (dangling.length) {
    return {
      ok: false,
      errors: [{ code: "dangling_anchor", opIndex: null, message: `anchor action(s) would point at missing section(s): ${dangling.join(", ")}` }],
    };
  }

  return { ok: true, spec: result.spec };
}

export function formatApplyErrors(errors: ApplyError[]): string {
  return errors.map((e) => (e.opIndex === null ? `spec${e.path ? ` ${e.path}` : ""}: ${e.message}` : `op ${e.opIndex}: ${e.message}`)).join("\n");
}
