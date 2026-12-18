import type { Section } from "@/spec";
import { Star } from "lucide-react";
import { liveReviews } from "../lib/bound";
import { Head, SectionShell, type Ctx } from "../ui";

type S = Extract<Section, { type: "testimonials" }>;

function Rating({ value }: { value?: number }) {
  if (!value) return null;
  const full = Math.round(value);
  return (
    <p className="quote__rating" role="img" aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} size={15} strokeWidth={1.8} fill={n <= full ? "currentColor" : "none"} aria-hidden="true" />
      ))}
    </p>
  );
}

export function Testimonials({ s, ctx }: { s: S; ctx: Ctx }) {
  const live = liveReviews(ctx.bound, s.liveReviews);
  const items: { quote: string; author: string; role?: string; rating?: number }[] = live.length ? live : s.items;
  const sum = live.length ? ctx.bound.reviews.summary : null;
  return (
    <SectionShell s={s} className={`tm tm--${s.variant}`}>
      <Head eyebrow={s.eyebrow} heading={s.heading} />
      {sum && sum.count > 0 ? (
        <p className="tm__summary">
          <strong>{sum.average.toFixed(1)}</strong> out of 5 from {sum.count} {sum.count === 1 ? "review" : "reviews"}
        </p>
      ) : null}
      <ul className="tm__items" data-count={items.length}>
        {items.map((it, i) => (
          <li key={i} className="quote">
            <Rating value={it.rating} />
            <blockquote>
              <p>{it.quote}</p>
            </blockquote>
            <p className="quote__by">
              <strong>{it.author}</strong>
              {it.role ? <span>{it.role}</span> : null}
            </p>
          </li>
        ))}
      </ul>
    </SectionShell>
  );
}
