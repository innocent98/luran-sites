import type { Cta, Section } from "@/spec";
import { formatPrice, truncate } from "../lib/format";
import { ActionBtn, Btn, Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "price_list" }>;

/** "Book" on a service becomes "Hi, I'd like to book Box braids" on WhatsApp / in chat: the owner knows which one. */
function forItem(action: Cta["action"], name: string): Cta["action"] {
  if (action.kind === "whatsapp") return { kind: "whatsapp", message: truncate(`${action.message?.trim() || "Hi, I'd like to book"} ${name}`, 300) };
  if (action.kind === "chat") return { kind: "chat", prompt: truncate(`${action.prompt?.trim() || "I'd like to book"} ${name}`, 300) };
  return action;
}

export function PriceList({ s, ctx }: { s: S; ctx: Ctx }) {
  const locale = ctx.site.meta.locale === "en" ? "en-NG" : ctx.site.meta.locale;
  return (
    <SectionShell s={s} className={`pl pl--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} />
      <div className="pl__groups" data-groups={s.groups.length}>
        {s.groups.map((g, gi) => (
          <div key={gi} className="pl__group" role="group" aria-label={g.title}>
            <h3 className="pl__title">{g.title}</h3>
            <ul>
              {g.items.map((it, i) => (
                <li key={i} className="pl__item" data-has-cta={s.itemCta ? "1" : undefined}>
                  <div className="pl__line">
                    <span className="pl__name">{it.name}</span>
                    <span className="pl__dots" aria-hidden="true" />
                    {it.detail ? <span className="pl__detail">{it.detail}</span> : null}
                    {it.price ? <span className="pl__price">{formatPrice(it.price.amount, it.price.currency, locale)}</span> : null}
                  </div>
                  {it.description ? <p className="pl__desc">{it.description}</p> : null}
                  {s.itemCta ? (
                    <div className="pl__book">
                      <ActionBtn label={s.itemCta.label} action={forItem(s.itemCta.action, it.name)} ctx={ctx} kind="secondary" ariaLabel={`${s.itemCta.label}: ${it.name}`} />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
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
