import type { Section } from "@/spec";
import { Icon } from "../lib/icons";
import { Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "feature_list" }>;

export function FeatureList({ s }: { s: S; ctx: Ctx }) {
  return (
    <SectionShell s={s} className={`fl fl--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} sub={s.subheading} />
      <ul className="fl__items" data-count={s.items.length}>
        {s.items.map((it, i) => (
          <li key={i} className="fl__item">
            <span className="fl__icon">
              <Icon name={it.icon} size={s.variant === "icons" ? 30 : 22} />
            </span>
            <div className="fl__text">
              <h3>{it.title}</h3>
              <p>{it.body}</p>
            </div>
          </li>
        ))}
      </ul>
    </SectionShell>
  );
}
