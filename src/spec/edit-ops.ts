/**
 * EditOps v1: how a "tweak" is expressed. The AI (or the visual editor) never returns a whole
 * new site for a small change; it returns a short list of ops that the engine applies and
 * re-validates against SiteSpec. Ops address sections by `id`, never by array index.
 *
 * `props` in update_section is a shallow partial of the section's own fields (never `id` or `type`).
 * The engine validates the merged result against `Section`; an invalid result rejects the op.
 */
import { z } from "zod";
import { Section, Theme, Page, Cta } from "./schema";

const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/);

export const EditOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("update_section"), sectionId: id, props: z.record(z.string(), z.unknown()) }),
  z.object({ op: z.literal("add_section"), pageId: id, afterSectionId: id.nullable(), section: Section }),
  z.object({ op: z.literal("remove_section"), sectionId: id }),
  z.object({ op: z.literal("move_section"), sectionId: id, afterSectionId: id.nullable() }),
  z.object({ op: z.literal("set_theme"), theme: Theme.partial() }),
  z.object({ op: z.literal("set_theme_palette"), palette: Theme.shape.palette.partial() }),
  z.object({ op: z.literal("update_meta"), meta: z.record(z.string(), z.unknown()) }),
  z.object({ op: z.literal("set_header_cta"), cta: Cta.nullable() }),
  /**
   * Site-level, non-section settings (added by stream C, additive): shallow-merge each given key
   * into `contact` / `footer` / `chat` and REPLACE `nav` when given. `null` for an optional field
   * clears it. This is the only way to add a social link, change the phone/address/hours, or edit
   * the nav. Arrays inside `contact` (social, hours) are replaced whole, not merged.
   */
  z.object({
    op: z.literal("update_site"),
    contact: z.record(z.string(), z.unknown()).optional(),
    nav: z.array(z.object({ label: z.string(), pageSlug: z.string() })).optional(),
    footer: z.record(z.string(), z.unknown()).optional(),
    chat: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({ op: z.literal("add_page"), page: Page }),
  z.object({ op: z.literal("remove_page"), pageId: id }),
]);
export type EditOp = z.infer<typeof EditOp>;

export const EditOps = z.object({
  /** One short sentence the editor shows the user: what changed. */
  summary: z.string().min(1).max(200),
  ops: z.array(EditOp).min(1).max(12),
});
export type EditOps = z.infer<typeof EditOps>;
