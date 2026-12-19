/**
 * SiteRenderer: draws one page of a SiteSpec. Pure function of (spec, pageSlug, preview), so the
 * same component serves normal requests (server) and the editor preview (client hot-swap).
 *
 * Theme tokens become CSS variables on the wrapper; the style family, motion, density and button
 * style are `data-*` attributes that the stylesheets key off. Blocks never hard-code colours.
 */
import type { CSSProperties } from "react";
import type { Bound } from "@/api/schema";
import type { Section, SiteSpec } from "@/spec";
import { EMPTY_BOUND, withBoundContact } from "./lib/bound";
import { widgetConfig } from "./lib/widget-config";
import { LuranWidget } from "./client/luran-widget";
import { SiteFooter, SiteHeader } from "./site-chrome";
import { About } from "./sections/about";
import { Contact } from "./sections/contact";
import { CtaBanner } from "./sections/cta-banner";
import { Faq } from "./sections/faq";
import { FeatureList } from "./sections/feature-list";
import { Gallery } from "./sections/gallery";
import { Hero } from "./sections/hero";
import { PriceList } from "./sections/price-list";
import { ProductGrid } from "./sections/product-grid";
import { Stats } from "./sections/stats";
import { Testimonials } from "./sections/testimonials";
import { Team } from "./sections/team";
import { ProcessSteps } from "./sections/process-steps";
import { LogoStrip } from "./sections/logo-strip";
import { Location } from "./sections/location";
import { FormBlock } from "./sections/form";
import type { Ctx } from "./ui";
import { themeStyle } from "@/theme/tokens";

function Block({ s, ctx }: { s: Section; ctx: Ctx }) {
  switch (s.type) {
    case "hero": return <Hero s={s} ctx={ctx} />;
    case "product_grid": return <ProductGrid s={s} ctx={ctx} />;
    case "feature_list": return <FeatureList s={s} ctx={ctx} />;
    case "about": return <About s={s} ctx={ctx} />;
    case "gallery": return <Gallery s={s} ctx={ctx} />;
    case "testimonials": return <Testimonials s={s} ctx={ctx} />;
    case "faq": return <Faq s={s} ctx={ctx} />;
    case "cta_banner": return <CtaBanner s={s} ctx={ctx} />;
    case "contact": return <Contact s={s} ctx={ctx} />;
    case "price_list": return <PriceList s={s} ctx={ctx} />;
    case "stats": return <Stats s={s} ctx={ctx} />;
    case "team": return <Team s={s} ctx={ctx} />;
    case "process_steps": return <ProcessSteps s={s} ctx={ctx} />;
    case "logo_strip": return <LogoStrip s={s} ctx={ctx} />;
    case "location": return <Location s={s} ctx={ctx} />;
    case "form": return <FormBlock s={s} ctx={ctx} />;
  }
}

export function SiteRenderer({ spec: rawSpec, pageSlug, preview = false, bound = EMPTY_BOUND, host }: { spec: SiteSpec; pageSlug: string; preview?: boolean; bound?: Bound; host?: string }) {
  const spec = withBoundContact(rawSpec, bound);
  const page = spec.pages.find((p) => p.slug === pageSlug) ?? spec.pages.find((p) => p.slug === "") ?? spec.pages[0];
  const ctx: Ctx = { site: spec, page, preview, bound, host };
  const t = spec.theme;
  const demo = {
    tenantId: process.env.NEXT_PUBLIC_LURAN_DEMO_TENANT_ID,
    publicKey: process.env.NEXT_PUBLIC_LURAN_DEMO_PUBLIC_KEY,
  };
  const allowDemo = process.env.NODE_ENV !== "production" || process.env.LURAN_ALLOW_DEMO_WIDGET === "1";
  const tenantId = spec.chat.tenantId || (allowDemo ? demo.tenantId : undefined);
  const publicKey = spec.chat.publicKey || (allowDemo ? demo.publicKey : undefined);

  return (
    <div
      className="lsite"
      data-style={t.style}
      data-motion={t.motion}
      data-density={t.density}
      data-buttons={t.buttons}
      data-radius={t.radius}
      data-preview={preview ? "1" : undefined}
      style={themeStyle(t) as CSSProperties}
    >
      <a className="skip" href="#main">Skip to content</a>
      <SiteHeader ctx={ctx} />
      <main id="main">
        {/* every page needs exactly one h1: the hero supplies it, otherwise the page title does */}
        {page.sections.some((s) => s.type === "hero") ? null : <h1 className="sr-only">{page.title}</h1>}
        {page.sections.map((s) => (
          <Block key={s.id} s={s} ctx={ctx} />
        ))}
      </main>
      <SiteFooter ctx={ctx} />
      {!preview && spec.chat.enabled && tenantId && publicKey ? <LuranWidget tenantId={tenantId} publicKey={publicKey} config={widgetConfig()} /> : null}
    </div>
  );
}
