import type { Section } from "@/spec";
import { Head, Img, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "gallery" }>;

export function Gallery({ s }: { s: S; ctx: Ctx }) {
  return (
    <SectionShell s={s} className={`gal gal--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} />
      <ul className="gal__items">
        {s.images.map((im, i) => (
          <li key={i} className="gal__item">
            <figure>
              <div className="gal__frame">
                <Img image={im} />
              </div>
              {im.caption ? <figcaption>{im.caption}</figcaption> : null}
            </figure>
          </li>
        ))}
      </ul>
    </SectionShell>
  );
}
