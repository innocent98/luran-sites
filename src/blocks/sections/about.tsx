import type { Section } from "@/spec";
import { Art, Head, Img, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "about" }>;

export function About({ s }: { s: S; ctx: Ctx }) {
  const text = (
    <div className="about__text">
      <Head eyebrow={s.eyebrow} heading={s.heading} />
      <div className="about__prose">
        {s.paragraphs.map((p, i) => (
          <p key={i}>{p}</p>
        ))}
      </div>
      {s.stats.length > 0 && (
        <dl className="about__stats">
          {s.stats.map((st, i) => (
            <div key={i}>
              <dt>{st.label}</dt>
              <dd>{st.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
  return (
    <SectionShell s={s} className={`about about--${s.variant}`}>
      {s.variant === "split" || s.variant === "reversed" ? (
        <div className="about__grid">
          <div className="about__media">{s.image ? <Img image={s.image} sizes="(max-width: 860px) 100vw, 50vw" /> : <Art />}</div>
          {text}
        </div>
      ) : s.variant === "banner" ? (
        <div className="about__banner">
          {s.image ? (
            <div className="about__media about__media--wide">
              <Img image={s.image} eager sizes="(max-width: 1100px) 100vw, 1100px" />
            </div>
          ) : null}
          {text}
        </div>
      ) : (
        <div className="about__center">
          {text}
          {s.image ? (
            <div className="about__media about__media--wide">
              <Img image={s.image} sizes="(max-width: 1100px) 100vw, 1100px" />
            </div>
          ) : null}
        </div>
      )}
    </SectionShell>
  );
}
