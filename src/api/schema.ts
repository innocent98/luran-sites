/**
 * Wire shapes of the Luran public API the renderer consumes (docs/public-api.md).
 * zod is the source: `scripts/gen-schemas.ts` exports these as schema/public-api.*.schema.json for BE.
 * Unknown response fields are ignored (additive evolution); every documented key must be present.
 */
import { z } from "zod";

const Money = z.strictObject({ amount: z.number().nonnegative(), currency: z.string().length(3) });
const Iso = z.string().min(10).max(40);

export const BoundOffering = z.strictObject({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(160),
  description: z.string().max(1000).nullable(),
  price: Money.nullable(),
  imageUrl: z.string().max(1000).nullable(),
  category: z.string().max(80).nullable(),
  available: z.boolean(),
  updatedAt: Iso,
});

export const BoundReview = z.strictObject({
  id: z.string().min(1).max(80),
  author: z.string().min(1).max(80),
  text: z.string().min(1).max(1200),
  rating: z.number().int().min(1).max(5),
  date: Iso,
  source: z.string().max(40),
});

const Day = z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);
const Hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const BoundHours = z.strictObject({
  timezone: z.string().min(1).max(60),
  weekly: z.array(z.strictObject({ day: Day, opens: Hhmm.nullable(), closes: Hhmm.nullable() })).max(14),
  display: z.array(z.strictObject({ days: z.string().max(60), hours: z.string().max(60) })).max(14),
});

export const BoundContact = z.strictObject({
  whatsapp: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  address: z.string().nullable(),
  geo: z.strictObject({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).nullable(),
  social: z.array(z.strictObject({ network: z.string().max(30), url: z.string().max(1000) })).max(12),
});

export const Bound = z.strictObject({
  offerings: z.array(BoundOffering).max(200),
  reviews: z.strictObject({
    summary: z.strictObject({ count: z.number().int().nonnegative(), average: z.number().min(0).max(5) }).nullable(),
    items: z.array(BoundReview).max(50),
  }),
  hours: BoundHours.nullable(),
  contact: BoundContact,
  collections: z.array(z.unknown()).max(20),
});
export type Bound = z.infer<typeof Bound>;
/**
 * One owner-defined form (docs/public-api.md section 4). Kept OUT of `Bound` (which carries `unknown[]`) so a single
 * malformed form is dropped on its own instead of invalidating the whole by-host response.
 */
export const BoundFormField = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  type: z.enum(["text", "textarea", "email", "phone", "select", "checkbox", "number", "date"]),
  label: z.string().min(1).max(120),
  required: z.boolean(),
  maxLength: z.number().int().min(1).max(5000).optional(),
  choices: z.array(z.string().min(1).max(80)).min(1).max(20).optional(),
});
export const BoundCollection = z.object({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  title: z.string().min(1).max(120),
  submitLabel: z.string().min(1).max(40),
  successMessage: z.string().min(1).max(300),
  fields: z.array(BoundFormField).min(1).max(20),
});
export type BoundCollection = z.infer<typeof BoundCollection>;
export type BoundFormField = z.infer<typeof BoundFormField>;

export type BoundOffering = z.infer<typeof BoundOffering>;

export const SuspensionReason = z.enum(["abuse", "plan_lapsed", "owner_paused"]);

/** 12 lowercase hex characters: the first 12 of a sha256. Anything else never reaches a URL. */
const PartsHash = z.string().regex(/^[0-9a-f]{12}$/);
/** The chat widget credentials of a bundle site: the tenant id and the PUBLIC key (`pk_live_...`, shipped to browsers by design). */
const WidgetCreds = z.strictObject({ tenantId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), publicKey: z.string().regex(/^pk_live_[A-Za-z0-9_-]{8,128}$/) });

export const ByHostResponse = z.object({
  state: z.enum(["published", "unpublished", "suspended", "draft"]),
  siteId: z.string().min(1),
  versionId: z.string().min(1),
  etag: z.string().min(1),
  schemaVersion: z.number().int(),
  host: z.string(),
  primaryHost: z.string(),
  publishedAt: Iso.nullable(),
  suspended: z.boolean(),
  suspension: z.strictObject({ reason: SuspensionReason, since: Iso }).nullable(),
  plan: z.strictObject({ poweredByRequired: z.boolean() }),
  spec: z.unknown().nullable(), // validated with parseSiteSpec (contract v1), not here
  /** Chat-first builder: the validated site bundle (src/bundle/schema.ts), checked with validateBundle, not here. Absent on older APIs. */
  bundle: z.unknown().nullable().optional(),
  /** The parts runtime this published version is pinned to (`parts.<hash>.js`). camelCase on the wire; snake_case accepted. */
  partsHash: PartsHash.nullable().optional(),
  parts_hash: PartsHash.nullable().optional(),
  /** Chat widget credentials for a bundle version (absent/null: no chat widget). Never the secret key. */
  widget: WidgetCreds.nullable().optional(),
  /** Stock photos the page shows and their photographer credits (absent when it shows none). Each entry is checked on use (`parsePhotoCredits`), so a bad one never fails the page. */
  photoCredits: z.array(z.unknown()).max(50).nullable().optional(),
  bound: Bound.nullable(),
});
export type ByHostResponse = z.infer<typeof ByHostResponse>;

export const ErrorEnvelope = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) });

export const HostsResponse = z.object({ siteId: z.string(), hosts: z.array(z.string()).max(50), primaryHost: z.string() });

/** GET /public/sites/secure-host: which site a secure (checkout) host belongs to. */
export const SecureHostResponse = z.object({
  siteId: z.string().min(1),
  publicHost: z.string().min(1).max(253),
  state: z.enum(["published", "offline"]),
  // Buyer sign-in. Absent (an older API) or odd means off: a shop never stops selling over it, and the API enforces a requirement itself.
  signIn: z.object({ enabled: z.boolean(), required: z.boolean() }).optional().catch(undefined),
});

/** Body of POST /api/revalidate on the renderer. */
export const RevalidateBody = z.strictObject({
  tags: z
    .array(z.string().regex(/^(site|bound):[A-Za-z0-9_-]{1,64}$|^host:[a-z0-9.-]{1,253}$/))
    .min(1)
    .max(50),
});
