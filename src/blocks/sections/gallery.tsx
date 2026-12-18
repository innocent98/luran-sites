import type { Section } from "@/spec";
import { Head, Img, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "gallery" }>;

export function Gallery({ s }: { s: S; ctx: Ctx }) {
  return (
    <SectionShell s={s} className={`gal gal--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} />
      {/* The strip scrolls sideways: a scrollable region must be keyboard-focusable (axe scrollable-region-focusable). */}
      <ul
        className="gal__items"
        {...(s.variant === "strip" ? { tabIndex: 0, "aria-label": `${s.heading ?? "Gallery"}, scroll sideways` } : {})}
      >
        {s.images.map((im, i) => (
          <li key={i} className="gal__item">
            <figure>
              <div className="gal__frame">
                {/* when the caption repeats the alt text, a screen reader would say it twice: the caption carries it */}
                <Img image={im.caption && im.caption.trim().toLowerCase() === im.alt.trim().toLowerCase() ? { ...im, alt: "" } : im} sizes="(max-width: 760px) 50vw, 33vw" />
              </div>
              {im.caption ? <figcaption>{im.caption}</figcaption> : null}
            </figure>
          </li>
        ))}
      </ul>
    </SectionShell>
  );
}
