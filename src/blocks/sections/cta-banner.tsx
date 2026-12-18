import type { Section } from "@/spec";
import { Btn, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "cta_banner" }>;

export function CtaBanner({ s, ctx }: { s: S; ctx: Ctx }) {
  return (
    <SectionShell s={s} className={`cta cta--${s.variant}`}>
      <div className="cta__box">
        <div className="cta__copy">
          {s.eyebrow ? <p className="eyebrow">{s.eyebrow}</p> : null}
          <h2 className="title">{s.heading}</h2>
          {s.body ? <p className="lede">{s.body}</p> : null}
        </div>
        <div className="actions">
          <Btn cta={s.cta} ctx={ctx} kind="primary" />
          <Btn cta={s.secondaryCta} ctx={ctx} kind="secondary" />
        </div>
      </div>
    </SectionShell>
  );
}
