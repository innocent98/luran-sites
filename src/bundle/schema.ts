/**
 * Bundle v1: the contract for an AI-written site (design: chat-first site builder, plan section 2.1).
 *
 * A site version is a bundle: pages of sections plus ONE stylesheet and ONE script, validated on every write.
 * This file is the source of truth. `scripts/gen-bundle-corpus.ts` exports it as `schema/bundle-v1.schema.json`
 * and writes the shared corpus in `fixtures/bundles/`; the Python backend vendors both and must agree with them.
 *
 * Rules an implementation in another language must reproduce (the exported JSON Schema carries the structure,
 * the rest are CROSS RULES that JSON Schema cannot express):
 *  - Objects are closed: unknown keys are errors (`unknown_field`).
 *  - Length limits on text fields count Unicode CODE POINTS (JSON Schema `maxLength`, Python `len`), not UTF-16 units.
 *  - Size limits on html/css/js and on the whole bundle count UTF-8 BYTES; "KB" is 1024 bytes. The total is the
 *    byte length of the compact JSON of the parsed bundle (defaults applied): no spaces after `,` or `:`, non-ASCII
 *    written as is (JS `JSON.stringify`, Python `json.dumps(..., separators=(",", ":"), ensure_ascii=False)`).
 *  - Patterns end with `(?![\s\S])`, never `$` (Python's `$` also matches before a trailing newline).
 *  - Cross rules are reported ONLY when the structure is valid (same layering as the SiteSpec contract).
 */
import { z } from "zod";

const KB = 1024;
export const BUNDLE_LIMITS = {
  pages: 12,
  sectionsPerPage: 60,
  assets: 40,
  titleChars: 70,
  descriptionChars: 200,
  altChars: 160,
  slotRefChars: 200,
  pathChars: 60,
  sectionHtmlBytes: 40 * KB,
  cssBytes: 150 * KB,
  jsBytes: 100 * KB,
  totalBytes: 600 * KB,
} as const;

/** Stable, language-neutral error codes. `(code, path)` is what fixtures/bundles/invalid pins. */
export const BUNDLE_ERROR_CODES = [
  // structure (JSON Schema layer)
  "required", // a required property is missing
  "invalid_type", // wrong JSON type
  "unknown_field", // a property the schema does not define (objects are closed)
  "invalid_value", // not one of the allowed literal values, or an unknown `kind`
  "too_short", // string shorter than minLength
  "too_long", // string longer than maxLength (code points)
  "too_few", // array shorter than minItems
  "too_many", // array longer than maxItems
  "pattern", // string does not match its pattern (page path, section id, lang, colour)
  // size limits in bytes (cannot be expressed exactly in JSON Schema; the exported schema carries a sound maxLength)
  "html_too_large",
  "css_too_large",
  "js_too_large",
  // cross rules (not expressible in JSON Schema)
  "duplicate_section_id", // ids are unique across the layout and every page
  "duplicate_page_path",
  "duplicate_slot",
  "first_page_not_home", // pages[0].path must be "/"
  "html_forbidden_tag", // section html contains <html>, <head>, <body>, <script> or <style> (open or close tag)
  "total_too_large", // compact JSON of the bundle over 600 KB
] as const;
export type BundleErrorCode = (typeof BUNDLE_ERROR_CODES)[number];

const END = "(?![\\s\\S])";
export const SECTION_ID_PATTERN = `^[a-z][a-z0-9-]{1,40}${END}`;
export const PAGE_PATH_PATTERN = `^/(?:[a-z0-9-]+(?:/[a-z0-9-]+)?)?${END}`;
export const LANG_PATTERN = `^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*${END}`;
export const THEME_COLOR_PATTERN = `^#[0-9a-fA-F]{6}${END}`;
/**
 * Explicit case classes instead of a case-insensitive flag: Python's re.IGNORECASE folds non-ASCII letters
 * (U+017F matches "s") and JS does not, so a flag would make the two implementations disagree.
 * Implement WITHOUT any ignore-case flag and use `search` semantics.
 */
export const HTML_FORBIDDEN_TAG_PATTERN = "<\\/?(?:[hH][tT][mM][lL]|[hH][eE][aA][dD]|[bB][oO][dD][yY]|[sS][cC][rR][iI][pP][tT]|[sS][tT][yY][lL][eE])(?![A-Za-z0-9_-])";

const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).length;
const codePoints = (s: string) => {
  let n = 0;
  for (const ch of s) {
    void ch;
    n++;
  }
  return n;
};

/** Text whose limit counts code points; the JSON Schema export gets the same `maxLength`/`minLength`. */
const text = (max: number, min = 0) => {
  let s = z.string().refine((v) => codePoints(v) <= max, { error: "too_long" });
  if (min > 0) s = s.refine((v) => codePoints(v) >= min, { error: "too_short" });
  return s.meta({ maxLength: max, ...(min > 0 ? { minLength: min } : {}) });
};
/** Text whose limit counts UTF-8 bytes (html, css, js). Code points <= bytes, so `maxLength` is a sound partial check. */
const sized = (maxBytes: number, code: BundleErrorCode, min = 0) =>
  z
    .string()
    .refine((v) => bytes(v) <= maxBytes, { error: code })
    .meta({ maxLength: maxBytes, ...(min > 0 ? { minLength: min } : {}) })
    .check(...(min > 0 ? [z.minLength(min)] : []));
const patterned = (pattern: string, max: number) =>
  z.string().regex(new RegExp(pattern)).refine((v) => codePoints(v) <= max, { error: "too_long" }).meta({ pattern, maxLength: max });

const SectionId = patterned(SECTION_ID_PATTERN, 41);
const PagePath = patterned(PAGE_PATH_PATTERN, BUNDLE_LIMITS.pathChars);

export const SectionSchema = z.strictObject({
  id: SectionId,
  html: sized(BUNDLE_LIMITS.sectionHtmlBytes, "html_too_large", 1),
});

const SlotSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("upload"), ref: text(BUNDLE_LIMITS.slotRefChars, 1) }),
  z.strictObject({ kind: z.literal("offering"), ref: text(BUNDLE_LIMITS.slotRefChars, 1) }),
  z.strictObject({ kind: z.literal("generated"), ref: text(BUNDLE_LIMITS.slotRefChars, 1) }),
]);

export const SlotSchema = z.strictObject({
  slot: SectionId,
  alt: text(BUNDLE_LIMITS.altChars),
  source: SlotSource,
});

export const MetaSchema = z.strictObject({
  title: text(BUNDLE_LIMITS.titleChars, 1),
  description: text(BUNDLE_LIMITS.descriptionChars),
  lang: patterned(LANG_PATTERN, 35).default("en"),
  themeColor: patterned(THEME_COLOR_PATTERN, 7).optional(),
});

export const PageSchema = z.strictObject({
  path: PagePath,
  title: text(BUNDLE_LIMITS.titleChars, 1),
  description: text(BUNDLE_LIMITS.descriptionChars),
  sections: z.array(SectionSchema).min(1).max(BUNDLE_LIMITS.sectionsPerPage),
});

/** Structure only (what JSON Schema can say). Cross rules are layered on top by `BundleSchema` / `validateBundle`. */
const BundleStructure = z.strictObject({
  version: z.literal(1),
  meta: MetaSchema,
  layout: z.strictObject({ header: SectionSchema.nullable(), footer: SectionSchema.nullable() }),
  pages: z.array(PageSchema).min(1).max(BUNDLE_LIMITS.pages),
  css: sized(BUNDLE_LIMITS.cssBytes, "css_too_large"),
  js: sized(BUNDLE_LIMITS.jsBytes, "js_too_large"),
  assets: z.array(SlotSchema).max(BUNDLE_LIMITS.assets),
});
type Structure = z.output<typeof BundleStructure>;

export type CrossIssue = { code: BundleErrorCode; path: string };

/** Compact-JSON byte length: the number the 600 KB cap is measured on. */
export function bundleByteSize(bundle: unknown): number {
  return bytes(JSON.stringify(bundle));
}

const FORBIDDEN_TAG = new RegExp(HTML_FORBIDDEN_TAG_PATTERN);

/** Cross rules, in document order. Call only on a structurally valid bundle. */
export function crossRuleIssues(b: Structure): CrossIssue[] {
  const out: CrossIssue[] = [];
  const seen = new Set<string>();
  const checkSection = (s: { id: string; html: string }, at: string) => {
    if (seen.has(s.id)) out.push({ code: "duplicate_section_id", path: `${at}.id` });
    seen.add(s.id);
    if (FORBIDDEN_TAG.test(s.html)) out.push({ code: "html_forbidden_tag", path: `${at}.html` });
  };
  if (b.layout.header) checkSection(b.layout.header, "layout.header");
  if (b.layout.footer) checkSection(b.layout.footer, "layout.footer");
  const paths = new Set<string>();
  b.pages.forEach((p, i) => {
    if (i === 0 && p.path !== "/") out.push({ code: "first_page_not_home", path: "pages.0.path" });
    if (paths.has(p.path)) out.push({ code: "duplicate_page_path", path: `pages.${i}.path` });
    paths.add(p.path);
    p.sections.forEach((s, j) => checkSection(s, `pages.${i}.sections.${j}`));
  });
  const slots = new Set<string>();
  b.assets.forEach((a, i) => {
    if (slots.has(a.slot)) out.push({ code: "duplicate_slot", path: `assets.${i}.slot` });
    slots.add(a.slot);
  });
  if (bundleByteSize(b) > BUNDLE_LIMITS.totalBytes) out.push({ code: "total_too_large", path: "" });
  return out;
}

/** The schema for callers that just want a zod type (parts, tests). Prefer `validateBundle` for stable error codes. */
export const BundleSchema = BundleStructure.superRefine((b, ctx) => {
  for (const i of crossRuleIssues(b)) ctx.addIssue({ code: "custom", message: i.code, path: i.path === "" ? [] : i.path.split(".").map((k) => (/^\d+$/.test(k) ? Number(k) : k)) });
});
export type Bundle = z.output<typeof BundleStructure>;
export type BundleInput = z.input<typeof BundleStructure>;
export type Section = z.output<typeof SectionSchema>;
export type Page = z.output<typeof PageSchema>;
export type Slot = z.output<typeof SlotSchema>;

export type BundleError = { code: BundleErrorCode; path: string };
export type BundleResult = { ok: true; bundle: Bundle } | { ok: false; errors: BundleError[] };

const dotted = (p: PropertyKey[]) => p.map(String).join(".");

function present(root: unknown, p: PropertyKey[]): boolean {
  let cur: unknown = root;
  for (const k of p) {
    if (cur === null || typeof cur !== "object" || !(k in (cur as object))) return false;
    cur = (cur as Record<PropertyKey, unknown>)[k];
  }
  return cur !== undefined;
}

function mapIssue(iss: z.core.$ZodIssue, root: unknown): BundleError[] {
  const path = iss.path;
  switch (iss.code) {
    case "unrecognized_keys":
      return iss.keys.map((k) => ({ code: "unknown_field" as const, path: dotted([...path, k]) }));
    case "invalid_type":
      return [{ code: present(root, path) ? "invalid_type" : "required", path: dotted(path) }];
    case "too_small":
      return [{ code: iss.origin === "array" ? "too_few" : "too_short", path: dotted(path) }];
    case "too_big":
      return [{ code: iss.origin === "array" ? "too_many" : "too_long", path: dotted(path) }];
    case "invalid_format":
      return [{ code: "pattern", path: dotted(path) }];
    case "invalid_value":
      return [{ code: present(root, path) ? "invalid_value" : "required", path: dotted(path) }];
    case "invalid_union":
      return [{ code: "invalid_value", path: dotted(path) }];
    case "custom": {
      const code = iss.message as BundleErrorCode;
      return [{ code: (BUNDLE_ERROR_CODES as readonly string[]).includes(code) ? code : "invalid_value", path: dotted(path) }];
    }
    default:
      return [{ code: "invalid_value", path: dotted(path) }];
  }
}

/** Validate any JSON value as a bundle and report stable `{code, path}` errors (never throws). */
export function validateBundle(input: unknown): BundleResult {
  const s = BundleStructure.safeParse(input);
  if (!s.success) {
    const seen = new Set<string>();
    const errors: BundleError[] = [];
    for (const iss of s.error.issues)
      for (const e of mapIssue(iss, input)) {
        const k = `${e.code}@${e.path}`;
        if (!seen.has(k)) {
          seen.add(k);
          errors.push(e);
        }
      }
    return { ok: false, errors };
  }
  const cross = crossRuleIssues(s.data);
  if (cross.length) return { ok: false, errors: cross };
  return { ok: true, bundle: s.data };
}
