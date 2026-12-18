/**
 * Stable, language-neutral validation errors for the contract.
 *
 * zod's messages and issue shapes are an implementation detail; backends in other languages
 * cannot reproduce them. Every contract failure is therefore reported as `{ code, path }` where
 *  - `code` comes from the closed list below (this is what fixtures/contract pins), and
 *  - `path` is the dotted location in the document, array indices as numbers: `pages.0.sections.2.heading`
 *    (empty string = the document root). `message` is for humans and NOT part of the contract.
 *
 * Layering: cross-rule codes (duplicate_*, missing_home_page, nav_target_missing) are reported ONLY when the
 * structure is valid; if both kinds of fault exist, only the structural errors are returned.
 *
 * Matching rule for implementations: for every file in fixtures/contract/invalid, the set of
 * `(code, path)` pairs you produce must equal `expectedErrors` (the cases are single-fault on
 * purpose). For valid files you must produce none.
 */
import { SiteSpec } from "./schema";
import { migrateToLatest } from "./migrate";

export const ERROR_CODES = [
  // structure (JSON Schema layer)
  "required", // a required property is missing
  "invalid_type", // wrong JSON type
  "unknown_field", // a property the schema does not define (objects are closed)
  "invalid_value", // not one of the allowed enum/literal values, or an unknown `type`/`op` discriminator
  "too_short", // string shorter than minLength
  "too_long", // string longer than maxLength
  "too_few", // array shorter than minItems
  "too_many", // array longer than maxItems
  "too_small", // number below minimum
  "too_large", // number above maximum
  "pattern", // string does not match its pattern (hex colour, slug, locale ...)
  "unsafe_url", // a SafeUrl failed (javascript:, data:, //host, whitespace, plain http ...)
  "unsafe_image_src", // a SafeImageSrc failed
  "invalid_email",
  // cross rules (not expressible in JSON Schema)
  "duplicate_page_id",
  "duplicate_page_slug",
  "missing_home_page",
  "nav_target_missing",
  "duplicate_section_id",
  // versioning
  "unsupported_schema_version", // schema_version newer than this implementation, or not a known number
  "not_an_object",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type ContractError = { code: ErrorCode; path: string; message: string };

type Raw = { code: string; path: PropertyKey[]; message: string } & Record<string, unknown>;

function at(doc: unknown, path: PropertyKey[]): unknown {
  let cur: unknown = doc;
  for (const k of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<PropertyKey, unknown>)[k as string];
  }
  return cur;
}

const dot = (p: PropertyKey[]) => p.map(String).join(".");

/** Convert zod issues into contract errors. Exported for tests. */
export function toContractErrors(doc: unknown, issues: readonly Raw[]): ContractError[] {
  const out: ContractError[] = [];
  const push = (code: ErrorCode, path: PropertyKey[], message: string) => out.push({ code, path: dot(path), message });
  for (const i of issues) {
    const path = i.path;
    switch (i.code) {
      case "invalid_type":
        push(at(doc, path) === undefined ? "required" : "invalid_type", path, i.message);
        break;
      case "unrecognized_keys":
        for (const k of (i.keys as string[]) ?? []) push("unknown_field", [...path, k], i.message);
        break;
      case "invalid_value":
      case "invalid_union":
        push(at(doc, path) === undefined ? "required" : "invalid_value", path, i.message);
        break;
      case "too_big":
        push(i.origin === "array" ? "too_many" : i.origin === "string" ? "too_long" : "too_large", path, i.message);
        break;
      case "too_small":
        push(i.origin === "array" ? "too_few" : i.origin === "string" ? "too_short" : "too_small", path, i.message);
        break;
      case "invalid_format": {
        if (i.format === "email") push("invalid_email", path, i.message);
        else if (i.message.startsWith("must be an https URL, a /relative")) push("unsafe_url", path, i.message);
        else if (i.message.startsWith("must be an https URL or a /relative")) push("unsafe_image_src", path, i.message);
        else push("pattern", path, i.message);
        break;
      }
      case "custom": {
        const code = (i.params as { code?: ErrorCode } | undefined)?.code;
        if (code) push(code, path, i.message);
        else push("invalid_value", path, i.message);
        break;
      }
      default:
        push("invalid_value", path, i.message);
    }
  }
  return out;
}

export type ValidateResult = { ok: true; spec: SiteSpec } | { ok: false; errors: ContractError[] };

/** Validate an already-latest document. Does not migrate. */
export function validateSiteSpec(doc: unknown): ValidateResult {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    return { ok: false, errors: [{ code: "not_an_object", path: "", message: "a site spec must be a JSON object" }] };
  }
  const r = SiteSpec.safeParse(doc);
  if (r.success) return { ok: true, spec: r.data };
  // Cross rules assume a structurally valid document: report them only when the structure is fine.
  const all = r.error.issues as unknown as Raw[];
  const structural = all.filter((i) => i.code !== "custom");
  return { ok: false, errors: toContractErrors(doc, structural.length ? structural : all) };
}

/**
 * THE entry point for loading a stored spec: migrate old documents to the latest schema_version,
 * then validate. Everything that reads specs from disk, the database or a client should use this.
 */
export function parseSiteSpec(doc: unknown): ValidateResult & { migratedFrom?: number } {
  const m = migrateToLatest(doc);
  if (!m.ok) return { ok: false, errors: [m.error] };
  const v = validateSiteSpec(m.doc);
  return m.from !== m.to ? { ...v, migratedFrom: m.from } : v;
}
