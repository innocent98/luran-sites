import type { Section } from "@/spec";
import { ChevronDown } from "lucide-react";
import { Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "faq" }>;

export function Faq({ s }: { s: S; ctx: Ctx }) {
  return (
    <SectionShell s={s} className={`faq faq--${s.variant}`}>
      <div className="faq__grid">
        <Head eyebrow={s.eyebrow} heading={s.heading} />
        <div className="faq__list">
          {s.items.map((it, i) =>
            s.variant === "accordion" ? (
              <details key={i} className="faq__item" name={`faq-${s.id}`}>
                <summary>
                  <span>{it.q}</span>
                  <ChevronDown className="faq__chev" size={20} strokeWidth={1.8} aria-hidden="true" />
                </summary>
                <div className="faq__a">
                  <p>{it.a}</p>
                </div>
              </details>
            ) : (
              <div key={i} className="faq__item faq__item--open">
                <h3>{it.q}</h3>
                <p>{it.a}</p>
              </div>
            ),
          )}
        </div>
      </div>
    </SectionShell>
  );
}
