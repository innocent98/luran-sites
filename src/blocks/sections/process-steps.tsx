import type { Section } from "@/spec";
import { Btn, Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "process_steps" }>;

export function ProcessSteps({ s, ctx }: { s: S; ctx: Ctx }) {
  return (
    <SectionShell s={s} className={`steps steps--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} sub={s.subheading} />
      {/* A real sequence, so an ordered list: assistive tech announces "1 of 4". */}
      <ol className="steps__list" data-count={s.steps.length}>
        {s.steps.map((st, i) => (
          <li key={i} className="steps__item">
            <span className="steps__n" aria-hidden="true">{i + 1}</span>
            <div className="steps__text">
              <h3>{st.title}</h3>
              <p>{st.body}</p>
            </div>
          </li>
        ))}
      </ol>
      {s.cta ? (
        <div className="actions steps__cta">
          <Btn cta={s.cta} ctx={ctx} kind="primary" />
        </div>
      ) : null}
    </SectionShell>
  );
}
