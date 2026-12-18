/**
 * SEO building blocks shared by the page metadata, the sitemap, robots.txt, the OG image and JSON-LD.
 * Everything is derived from the validated SiteSpec (+ live `bound` data): nothing here trusts free text as markup.
 */
import { safeHref, safeImageSrc } from "@/blocks/lib/url-guard";
import type { Published } from "./tenant";

/** Canonical origin: the primary host over https in production (http locally, where there is no TLS). */
export function originFor(site: Pick<Published, "primaryHost" | "host">): string {
  const scheme = process.env.NODE_ENV === "production" && process.env.SITES_INSECURE_ORIGIN !== "1" ? "https" : "http";
  return `${scheme}://${site.primaryHost || site.host}`;
}

export function pageUrl(site: Published, slug: string): string {
  return `${originFor(site)}${slug ? `/${slug}` : "/"}`;
}

/** An image src the guard accepts, made absolute against the site origin; null when it fails the guard. */
export function absoluteImage(site: Published, src: string | undefined | null): string | null {
  const ok = safeImageSrc(src);
  if (!ok) return null;
  return ok.startsWith("/") ? `${originFor(site)}${ok}` : ok;
}

/** "en-NG" -> "en_NG" (Open Graph locale format); bare "en" stays "en". */
export function ogLocale(locale: string): string {
  return locale.replace("-", "_");
}

const DAY: Record<string, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

type Json = Record<string, unknown>;

/** schema.org LocalBusiness (+ Product for every priced item) for one page. Plain data: serialised by <JsonLd>. */
export function jsonLdFor(site: Published, slug: string): Json[] {
  const spec = site.spec;
  const c = spec.contact;
  const out: Json[] = [];
  const first = spec.pages.flatMap((p) => p.sections).find((s) => s.type === "hero" && s.image);
  const heroImage = first && first.type === "hero" ? absoluteImage(site, first.image?.src) : null;

  const biz: Json = {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    "@id": `${originFor(site)}/#business`,
    name: spec.meta.name,
    description: spec.meta.description,
    url: `${originFor(site)}/`,
  };
  if (heroImage) biz.image = heroImage;
  if (c.phone) biz.telephone = c.phone;
  if (c.email) biz.email = c.email;
  if (c.address) biz.address = { "@type": "PostalAddress", streetAddress: c.address };
  const sameAs = c.social.map((s) => safeHref(s.url)).filter((u): u is string => !!u && u.startsWith("https://"));
  if (sameAs.length) biz.sameAs = sameAs;
  const hours = site.bound.hours;
  if (hours && hours.weekly.length) {
    biz.openingHoursSpecification = hours.weekly
      .filter((w) => w.opens && w.closes)
      .map((w) => ({ "@type": "OpeningHoursSpecification", dayOfWeek: DAY[w.day] ?? w.day, opens: w.opens, closes: w.closes }));
  } // free-text hours cannot be expressed as structured data; the visible page still shows them
  out.push(biz);

  const page = spec.pages.find((p) => p.slug === slug);
  for (const s of page?.sections ?? []) {
    if (s.type !== "product_grid") continue;
    for (const it of s.items) {
      if (!it.price) continue;
      const live = it.offeringId ? site.bound.offerings.find((o) => o.id === it.offeringId) : undefined;
      const price = live?.price ?? it.price;
      const img = absoluteImage(site, live?.imageUrl ?? it.image?.src);
      const p: Json = {
        "@context": "https://schema.org",
        "@type": "Product",
        name: live?.name ?? it.name,
        offers: {
          "@type": "Offer",
          price: price.amount,
          priceCurrency: price.currency,
          availability: live && !live.available ? "https://schema.org/OutOfStock" : "https://schema.org/InStock",
          url: `${pageUrl(site, slug)}#${s.id}`,
        },
      };
      const d = live?.description ?? it.description;
      if (d) p.description = d;
      if (img) p.image = img;
      out.push(p);
    }
  }
  return out;
}

/** JSON that is safe inside a <script> element: every `<` becomes \u003c (still valid JSON). */
export function safeJson(data: unknown): string {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
