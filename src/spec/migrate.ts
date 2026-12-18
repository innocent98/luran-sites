/**
 * Spec migrations: old saved sites must always render.
 *
 * Every stored spec carries `schema_version`. When the contract changes, bump
 * `LATEST_SCHEMA_VERSION`, add `MIGRATIONS[N]` (N -> N+1, pure, total on any valid version-N
 * document) and a fixture `fixtures/contract/migrate/vN-*.json` with its expected upgraded form.
 * Never edit an old migration after release.
 *
 *  v0  the one-day spike: the document had `version: 1` and no `schema_version`.
 *  v1  contract v1 (frozen): `schema_version: 1`, closed objects, regex-based URL rules.
 *
 * `migrateToLatest` only reshapes; it does NOT validate (call `parseSiteSpec` for both).
 */
import type { ContractError } from "./errors";

type Json = Record<string, unknown>;

export const LATEST_SCHEMA_VERSION = 1;

/** MIGRATIONS[N] upgrades a version-N document to version N+1. */
export const MIGRATIONS: Record<number, (doc: Json) => Json> = {
  0: (doc) => {
    const { version: _legacy, ...rest } = doc;
    void _legacy;
    return { schema_version: 1, ...rest };
  },
};

/** Version of a raw document, or null when it cannot be told. */
export function detectSchemaVersion(doc: Json): number | null {
  if ("schema_version" in doc) {
    const v = doc.schema_version;
    return typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : null;
  }
  // Spike documents: `version: 1`, no schema_version.
  if (doc.version === 1) return 0;
  return null;
}

export type MigrateResult =
  | { ok: true; doc: Json; from: number; to: number }
  | { ok: false; error: ContractError };

export function migrateToLatest(raw: unknown): MigrateResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: { code: "not_an_object", path: "", message: "a site spec must be a JSON object" } };
  }
  let doc = structuredClone(raw) as Json;
  const from = detectSchemaVersion(doc);
  if (from === null || from > LATEST_SCHEMA_VERSION) {
    return {
      ok: false,
      error: {
        code: "unsupported_schema_version",
        path: "schema_version",
        message: from === null ? "missing or unknown schema_version" : `schema_version ${from} is newer than this renderer supports (${LATEST_SCHEMA_VERSION})`,
      },
    };
  }
  for (let v = from; v < LATEST_SCHEMA_VERSION; v++) {
    const step = MIGRATIONS[v];
    if (!step) {
      return { ok: false, error: { code: "unsupported_schema_version", path: "schema_version", message: `no migration from version ${v}` } };
    }
    doc = step(doc);
  }
  return { ok: true, doc, from, to: LATEST_SCHEMA_VERSION };
}
