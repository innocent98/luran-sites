import type { Section } from "@/spec";
import { formatPrice } from "../lib/format";
import { Btn, Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "price_list" }>;

export function PriceList({ s, ctx }: { s: S; ctx: Ctx }) {
  const locale = ctx.site.meta.locale === "en" ? "en-NG" : ctx.site.meta.locale;
  return (
    <SectionShell s={s} className={`pl pl--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} />
      <div className="pl__groups" data-groups={s.groups.length}>
        {s.groups.map((g, gi) => (
          <section key={gi} className="pl__group" aria-label={g.title}>
            <h3 className="pl__title">{g.title}</h3>
            <ul>
              {g.items.map((it, i) => (
                <li key={i} className="pl__item">
                  <div className="pl__line">
                    <span className="pl__name">{it.name}</span>
                    <span className="pl__dots" aria-hidden="true" />
                    {it.detail ? <span className="pl__detail">{it.detail}</span> : null}
                    {it.price ? <span className="pl__price">{formatPrice(it.price.amount, it.price.currency, locale)}</span> : null}
                  </div>
                  {it.description ? <p className="pl__desc">{it.description}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {s.cta ? (
        <div className="actions pl__cta">
          <Btn cta={s.cta} ctx={ctx} kind="primary" />
        </div>
      ) : null}
    </SectionShell>
  );
}
