import type { Section } from "@/spec";
import { LeadForm } from "../client/lead-form";
import { collectionFor } from "../lib/forms";
import { Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "form" }>;

/** Renders nothing when the named form is not an active, valid form of this site (archived, deleted, malformed). */
export function FormBlock({ s, ctx }: { s: S; ctx: Ctx }) {
  const collection = collectionFor(ctx.bound, s.collection);
  if (!collection) return null;
  return (
    <SectionShell s={s} className={`form form--${s.variant}`}>
      <div className="form__grid">
        <Head eyebrow={s.eyebrow} heading={s.heading} sub={s.body} />
        <div className="form__card">
          <LeadForm collection={collection} preview={ctx.preview} />
        </div>
      </div>
    </SectionShell>
  );
}
