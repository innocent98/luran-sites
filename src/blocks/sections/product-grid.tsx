import type { Section } from "@/spec";
import { formatPrice, truncate } from "../lib/format";
import { ActionBtn, Art, Head, Img, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "product_grid" }>;

export function ProductGrid({ s, ctx }: { s: S; ctx: Ctx }) {
  const { site } = ctx;
  return (
    <SectionShell s={s} className={`pg pg--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} sub={s.subheading} />
      <ul className="pg__grid" data-cols={s.columns}>
        {s.items.map((it) => {
          const price = it.price ? formatPrice(it.price.amount, it.price.currency, site.meta.locale === "en" ? "en-NG" : site.meta.locale) : null;
          const ask = `Hi ${site.meta.name}, I'd like to order: ${it.name}${price ? ` (${price})` : ""}.`;
          return (
            <li key={it.id} className="pcard">
              <div className="pcard__media">
                {it.image ? <Img image={it.image} sizes="(max-width: 760px) 50vw, 33vw" /> : <Art />}
                {it.badge ? <span className="pcard__badge">{it.badge}</span> : null}
              </div>
              <div className="pcard__body">
                <div className="pcard__row">
                  <h3 className="pcard__name">{it.name}</h3>
                  {price ? <p className="pcard__price">{price}</p> : null}
                </div>
                {it.description ? <p className="pcard__desc">{it.description}</p> : null}
                {s.itemAction !== "none" ? (
                  <ActionBtn
                    label={s.itemActionLabel}
                    kind="secondary"
                    className="pcard__btn"
                    ctx={ctx}
                    action={
                      s.itemAction === "whatsapp"
                        ? { kind: "whatsapp", message: truncate(ask, 300) }
                        : { kind: "chat", prompt: truncate(`Tell me about the ${it.name}`, 300) }
                    }
                  />
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </SectionShell>
  );
}
