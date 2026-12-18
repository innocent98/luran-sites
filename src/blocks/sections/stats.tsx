import type { Section } from "@/spec";
import { Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "stats" }>;

export function Stats({ s }: { s: S; ctx: Ctx }) {
  return (
    <SectionShell s={s} className={`stats stats--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} />
      <dl className="stats__items" data-count={s.items.length}>
        {s.items.map((it, i) => (
          <div key={i} className="stats__item">
            <dt>{it.label}</dt>
            <dd>{it.value}</dd>
          </div>
        ))}
      </dl>
    </SectionShell>
  );
}
