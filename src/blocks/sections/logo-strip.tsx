import type { Section } from "@/spec";
import { Img, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "logo_strip" }>;

export function LogoStrip({ s }: { s: S; ctx: Ctx }) {
  return (
    <SectionShell s={s} className={`logos logos--${s.variant}`}>
      {s.heading || s.eyebrow ? <p className="logos__lead">{s.heading ?? s.eyebrow}</p> : null}
      <ul className="logos__items" data-count={s.items.length}>
        {s.items.map((it, i) => (
          <li key={i} className="logos__item">
            {it.image ? <Img image={{ src: it.image.src, alt: it.image.alt || it.name }} sizes="160px" /> : <span className="logos__name">{it.name}</span>}
          </li>
        ))}
      </ul>
    </SectionShell>
  );
}
