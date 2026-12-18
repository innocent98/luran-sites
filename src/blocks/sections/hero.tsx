import type { Section } from "@/spec";
import { Icon } from "../lib/icons";
import { Art, Btn, Head, Img, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "hero" }>;

export function Hero({ s, ctx }: { s: S; ctx: Ctx }) {
  const copy = (
    <div className="hero__copy">
      <Head eyebrow={s.eyebrow} heading={s.heading} sub={s.subheading} level={1} />
      {(s.primaryCta || s.secondaryCta) && (
        <div className="actions">
          <Btn cta={s.primaryCta} ctx={ctx} kind="primary" />
          <Btn cta={s.secondaryCta} ctx={ctx} kind="secondary" />
        </div>
      )}
      {s.badges.length > 0 && (
        <ul className="badges">
          {s.badges.map((b, i) => (
            <li key={i}>
              <Icon name="check" size={15} strokeWidth={2.4} />
              <span>{b}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  // Without an image, only the split layout keeps a decorative panel; the others collapse to type.
  const media =
    s.image || s.variant === "split" ? (
      <div className="hero__media">{s.image ? <Img image={s.image} eager /> : <Art />}</div>
    ) : null;

  if (s.variant === "fullbleed") {
    return (
      <SectionShell s={s} className="hero hero--fullbleed" bare>
        <div className="hero__bg">{s.image ? <Img image={s.image} eager /> : <Art />}</div>
        <div className="hero__shade" />
        <div className="wrap hero__inner">{copy}</div>
      </SectionShell>
    );
  }
  return (
    <SectionShell s={s} className={`hero hero--${s.variant}${media ? "" : " hero--text"}`}>
      <div className="hero__grid">
        {copy}
        {media}
      </div>
    </SectionShell>
  );
}
