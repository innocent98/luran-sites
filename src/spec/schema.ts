/**
 * SiteSpec v1: THE CONTRACT.
 *
 * One schema, four consumers: the AI generator, the visual/chat editor, the renderer and
 * (later) the code exporter. Contract v1 is FROZEN (see docs/public-api.md and fixtures/contract):
 * additive changes need a new `schema_version` plus a migrator in `migrate.ts`.
 *
 * Three layers, each exported so other languages can reimplement them:
 *   1. structure   - this zod schema, exported as JSON Schema in `schema/site-spec.schema.json`
 *                    (URL rules travel as regex `pattern`s, objects are closed: unknown keys fail);
 *   2. cross rules - `crossRuleIssues()` below: things JSON Schema cannot say (unique page slugs,
 *                    home page exists, nav targets exist, section ids unique site-wide);
 *   3. edit engine - `src/edit/apply.ts` + `src/spec/safety.ts`, tested on fixtures/contract/ops.
 *
 * Safety rules baked in (do not weaken):
 *  - No HTML, no scripts, no raw CSS anywhere. All text is plain text; React escapes it.
 *  - Every URL goes through `SafeUrl` / `SafeImageSrc` (https, relative, mailto, tel only).
 *  - Fonts and icons come from fixed allowlists, colours must be hex.
 *  - Every section has a stable `id` so edits address it by id, never by array index.
 */
import { z } from "zod";
import { SAFE_IMAGE_PATTERN, SAFE_URL_PATTERN, URL_MAX_LENGTH } from "./url-rules";

// ---------- primitives ----------

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "hex colour like #1a2b3c");
const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, "lowercase slug id");

/**
 * Links the site may render. No `javascript:`, `data:` or protocol-relative URLs.
 * The rule is a regex (see url-rules.ts) so it survives JSON Schema export.
 */
export const SafeUrl = z
  .string()
  .max(URL_MAX_LENGTH)
  .regex(new RegExp(SAFE_URL_PATTERN), "must be an https URL, a /relative path, an #anchor, mailto: or tel:");

/** Images the site may render: https or a relative path. */
export const SafeImageSrc = z
  .string()
  .max(URL_MAX_LENGTH)
  .regex(new RegExp(SAFE_IMAGE_PATTERN), "must be an https URL or a /relative path");

export const ImageRef = z.strictObject({
  src: SafeImageSrc,
  alt: z.string().min(1).max(160),
});
export type ImageRef = z.infer<typeof ImageRef>;

// ---------- actions (what a button does) ----------

/**
 * Luran's edge: a button can open WhatsApp or the AI chat, not just a link.
 *  - whatsapp: opens wa.me/<contact.whatsapp> with `message` prefilled
 *  - chat:     opens the Luran chat widget, optionally sending `prompt` as the first message
 *  - anchor:   scrolls to a section id on the same page
 */
export const Action = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("link"), href: SafeUrl }),
  z.strictObject({ kind: z.literal("whatsapp"), message: z.string().max(300).optional() }),
  z.strictObject({ kind: z.literal("chat"), prompt: z.string().max(300).optional() }),
  z.strictObject({ kind: z.literal("anchor"), sectionId: id }),
  z.strictObject({ kind: z.literal("call") }),
]);
export type Action = z.infer<typeof Action>;

export const Cta = z.strictObject({
  label: z.string().min(1).max(32),
  action: Action,
});
export type Cta = z.infer<typeof Cta>;

// ---------- theme: the design tokens ----------

/** Fixed font pairings keep every site typographically deliberate. Renderer maps to real fonts. */
export const FontPairing = z.enum([
  "editorial-serif", // display serif headings + clean sans body
  "modern-sans", // geometric sans + neutral sans
  "friendly-rounded", // rounded sans + humanist sans
  "bold-grotesk", // heavy grotesk headings + sans body
  "classic-serif", // serif headings + serif body
  "tech-mono", // mono accents + sans body
  // added in contract v1.1 (additive; see src/theme/pairings.ts for the actual fonts)
  "luxe-display", // light garamond display + geometric sans: fashion, beauty
  "warm-humanist", // soft serif + friendly sans: food, craft
  "geometric-clean", // geometric display + neutral sans
  "soft-serif", // calligraphic serif + rounded sans: wellness, education
  "condensed-impact", // condensed display: fitness, events
  "magazine-serif", // heavy display serif
  "swiss-neutral", // tight neutral grotesk: agencies, professional
  "space-tech", // quirky grotesk: tech, creative
  "market-poppins", // Poppins throughout: the familiar small-business look
  "market-montserrat", // Montserrat + Open Sans: familiar, legible
  "didone-fashion", // high-contrast didone: boutiques, tailors
  "zine-mono", // typewriter display
  "sturdy-slab", // slab serif: trades, logistics
  "humanist-trust", // readable serif + humanist sans: legal, finance, clinics
]);

/**
 * `style` is the ART DIRECTION family, not just a colour scheme. It changes layout rhythm,
 * variant defaults, shape language and motion. The renderer must make the families look
 * genuinely different from each other.
 */
export const StyleFamily = z.enum(["atelier", "pulse", "bloom", "slate"]);

export const Theme = z.strictObject({
  style: StyleFamily,
  fonts: FontPairing,
  palette: z.strictObject({
    primary: hex,
    accent: hex,
    background: hex,
    surface: hex,
    text: hex,
    muted: hex,
  }),
  radius: z.enum(["none", "sm", "md", "lg", "full"]),
  density: z.enum(["compact", "comfortable", "spacious"]),
  buttons: z.enum(["solid", "outline", "pill"]),
  motion: z.enum(["none", "subtle", "lively"]),
});
export type Theme = z.infer<typeof Theme>;

// ---------- sections (the block library) ----------

export const IconName = z.enum([
  "truck", "shield", "star", "heart", "clock", "map-pin", "phone", "mail", "gift",
  "sparkles", "leaf", "scissors", "utensils", "shirt", "credit-card", "message-circle",
  "check", "users", "award", "refresh",
]);

const sectionBase = {
  id,
  /** Surface the section sits on. */
  tone: z.enum(["default", "surface", "primary", "inverted"]).default("default"),
  /** Optional eyebrow label shown above the heading. */
  eyebrow: z.string().max(40).optional(),
};

export const Hero = z.strictObject({
  ...sectionBase,
  type: z.literal("hero"),
  variant: z.enum(["split", "centered", "fullbleed", "editorial"]),
  heading: z.string().min(1).max(90),
  subheading: z.string().max(220).optional(),
  primaryCta: Cta.optional(),
  secondaryCta: Cta.optional(),
  image: ImageRef.optional(),
  /** Short trust line, e.g. "Free delivery in Lagos". */
  badges: z.array(z.string().max(40)).max(4).default([]),
});

const Price = z.strictObject({
  amount: z.number().nonnegative(),
  /** ISO 4217, e.g. NGN, USD. */
  currency: z.string().length(3),
});

export const ProductItem = z.strictObject({
  id,
  name: z.string().min(1).max(80),
  description: z.string().max(240).optional(),
  price: Price.optional(),
  image: ImageRef.optional(),
  badge: z.string().max(24).optional(),
  /** Binds the card to a Luran offering (`bound.offerings[].id`): name, price, image and availability stay live. */
  offeringId: z.string().max(64).optional(),
});

export const ProductGrid = z.strictObject({
  ...sectionBase,
  type: z.literal("product_grid"),
  variant: z.enum(["cards", "editorial", "compact"]),
  heading: z.string().min(1).max(90),
  subheading: z.string().max(220).optional(),
  columns: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  items: z.array(ProductItem).min(1).max(24),
  /** What the item's button does: order on WhatsApp, ask the AI, or open a link. */
  itemAction: z.enum(["whatsapp", "chat", "none"]),
  itemActionLabel: z.string().max(24).default("Order"),
});

export const FeatureList = z.strictObject({
  ...sectionBase,
  type: z.literal("feature_list"),
  variant: z.enum(["cards", "icons", "list"]),
  heading: z.string().min(1).max(90),
  subheading: z.string().max(220).optional(),
  items: z
    .array(z.strictObject({ icon: IconName, title: z.string().min(1).max(60), body: z.string().max(200) }))
    .min(2)
    .max(8),
});

export const About = z.strictObject({
  ...sectionBase,
  type: z.literal("about"),
  variant: z.enum(["split", "centered", "reversed", "banner"]),
  heading: z.string().min(1).max(90),
  paragraphs: z.array(z.string().min(1).max(600)).min(1).max(4),
  image: ImageRef.optional(),
  stats: z.array(z.strictObject({ value: z.string().max(16), label: z.string().max(40) })).max(4).default([]),
});

export const Gallery = z.strictObject({
  ...sectionBase,
  type: z.literal("gallery"),
  variant: z.enum(["grid", "masonry", "strip"]),
  heading: z.string().max(90).optional(),
  images: z.array(ImageRef.extend({ caption: z.string().max(120).optional() })).min(3).max(12),
});

export const Testimonials = z.strictObject({
  ...sectionBase,
  type: z.literal("testimonials"),
  variant: z.enum(["cards", "quote", "wall"]),
  heading: z.string().min(1).max(90),
  /** When true and the tenant has approved reviews, show those (newest first) instead of `items`. */
  liveReviews: z.boolean().optional(),
  items: z
    .array(
      z.strictObject({
        quote: z.string().min(1).max(300),
        author: z.string().min(1).max(60),
        role: z.string().max(60).optional(),
        rating: z.number().min(1).max(5).optional(),
      }),
    )
    .min(1)
    .max(8),
});

export const Faq = z.strictObject({
  ...sectionBase,
  type: z.literal("faq"),
  variant: z.enum(["accordion", "two_column", "cards"]),
  heading: z.string().min(1).max(90),
  items: z.array(z.strictObject({ q: z.string().min(1).max(160), a: z.string().min(1).max(500) })).min(2).max(12),
});

export const CtaBanner = z.strictObject({
  ...sectionBase,
  type: z.literal("cta_banner"),
  variant: z.enum(["centered", "split", "bar"]),
  heading: z.string().min(1).max(90),
  body: z.string().max(220).optional(),
  cta: Cta,
  secondaryCta: Cta.optional(),
});

export const Contact = z.strictObject({
  ...sectionBase,
  type: z.literal("contact"),
  variant: z.enum(["split", "card", "minimal"]),
  heading: z.string().min(1).max(90),
  body: z.string().max(220).optional(),
  showMap: z.boolean().default(false),
  showHours: z.boolean().default(true),
  /** Contact values come from `site.contact`; this section only chooses how to show them. */
  showWhatsappButton: z.boolean().default(true),
  showChatButton: z.boolean().default(true),
});

/** Restaurant menu, salon services, price list, class timetable. */
export const PriceList = z.strictObject({
  ...sectionBase,
  type: z.literal("price_list"),
  variant: z.enum(["columns", "list", "cards", "menu", "services"]),
  heading: z.string().min(1).max(90),
  groups: z
    .array(
      z.strictObject({
        title: z.string().min(1).max(60),
        items: z
          .array(
            z.strictObject({
              name: z.string().min(1).max(80),
              description: z.string().max(200).optional(),
              price: Price.optional(),
              /** e.g. "45 min" */
              detail: z.string().max(24).optional(),
            }),
          )
          .min(1)
          .max(20),
      }),
    )
    .min(1)
    .max(8),
  cta: Cta.optional(),
  /**
   * Per-item button (e.g. "Book"). The item name is appended to a whatsapp message or chat prompt,
   * so the owner gets "Hi, I'd like to book Box braids". Other actions are used as they are.
   */
  itemCta: Cta.optional(),
});

export const Stats = z.strictObject({
  ...sectionBase,
  type: z.literal("stats"),
  variant: z.enum(["row", "cards", "centered"]),
  heading: z.string().max(90).optional(),
  items: z.array(z.strictObject({ value: z.string().min(1).max(16), label: z.string().min(1).max(40) })).min(2).max(4),
});

/** People: founders, stylists, lawyers, coaches. Initials are drawn when there is no photo. */
export const Team = z.strictObject({
  ...sectionBase,
  type: z.literal("team"),
  variant: z.enum(["cards", "list", "portraits"]),
  heading: z.string().min(1).max(90),
  subheading: z.string().max(220).optional(),
  members: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(60),
        role: z.string().min(1).max(60),
        bio: z.string().max(240).optional(),
        image: ImageRef.optional(),
      }),
    )
    .min(1)
    .max(12),
});

/** A real sequence ("how it works", "how we work"); the renderer numbers the steps. */
export const ProcessSteps = z.strictObject({
  ...sectionBase,
  type: z.literal("process_steps"),
  variant: z.enum(["horizontal", "vertical", "cards"]),
  heading: z.string().min(1).max(90),
  subheading: z.string().max(220).optional(),
  steps: z.array(z.strictObject({ title: z.string().min(1).max(60), body: z.string().max(220) })).min(2).max(8),
  cta: Cta.optional(),
});

/** Clients, partners, press, brands stocked. Text names are shown when there is no logo image. */
export const LogoStrip = z.strictObject({
  ...sectionBase,
  type: z.literal("logo_strip"),
  variant: z.enum(["row", "grid"]),
  /** Short lead-in, e.g. "Trusted by". */
  heading: z.string().max(90).optional(),
  items: z.array(z.strictObject({ name: z.string().min(1).max(60), image: ImageRef.optional() })).min(3).max(12),
});

/**
 * Directions without a map embed (no third-party iframe, no tracking): the address from `site.contact`,
 * landmark and step-by-step directions the owner writes, opening hours, and a Maps link.
 */
export const Location = z.strictObject({
  ...sectionBase,
  type: z.literal("location"),
  variant: z.enum(["split", "card"]),
  heading: z.string().min(1).max(90),
  body: z.string().max(220).optional(),
  /** e.g. "Opposite First Bank, 2nd floor". */
  landmark: z.string().max(120).optional(),
  /** Ordered directions, e.g. "Take the Lekki-Epe expressway to Ajah". Numbered by the renderer. */
  directions: z.array(z.string().min(1).max(200)).max(6).default([]),
  parking: z.string().max(160).optional(),
  showHours: z.boolean().default(true),
  showMapsLink: z.boolean().default(true),
  cta: Cta.optional(),
});

/**
 * A visitor form (enquiry, quote, booking, order). The section names one of the site's Luran forms by key; the
 * fields, labels, button text and success message are the owner's, served live in `bound.collections` (so editing a
 * form never needs a publish). The renderer shows nothing when the key is not an active form.
 */
export const FormSection = z.strictObject({
  ...sectionBase,
  type: z.literal("form"),
  variant: z.enum(["card", "split"]),
  heading: z.string().min(1).max(90),
  body: z.string().max(220).optional(),
  /** `bound.collections[].key` of an active form. */
  collection: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, "form key like enquiry"),
});

export const Section = z.discriminatedUnion("type", [
  Hero,
  ProductGrid,
  FeatureList,
  About,
  Gallery,
  Testimonials,
  Faq,
  CtaBanner,
  Contact,
  PriceList,
  Stats,
  Team,
  ProcessSteps,
  LogoStrip,
  Location,
  FormSection,
]);
export type Section = z.infer<typeof Section>;
export type SectionType = Section["type"];

// ---------- pages and site ----------

export const Page = z.strictObject({
  id,
  /** "" is the home page; otherwise a single path segment like "menu". */
  slug: z.string().regex(/^[a-z0-9-]{0,40}$/),
  title: z.string().min(1).max(80),
  description: z.string().max(200).optional(),
  sections: z.array(Section).min(1).max(20),
});
export type Page = z.infer<typeof Page>;

export type CrossRuleCode = "duplicate_page_id" | "duplicate_page_slug" | "missing_home_page" | "nav_target_missing" | "duplicate_section_id";
export type CrossRuleIssue = { code: CrossRuleCode; path: (string | number)[]; message: string };

/**
 * Cross-field rules JSON Schema cannot express. Run AFTER the structure validates.
 * Backends reimplement exactly this; `fixtures/contract/invalid` pins every code and path.
 *
 *  duplicate_page_id     two pages share an `id`                      path pages.<i>.id
 *  duplicate_page_slug   two pages share a `slug`                     path pages.<i>.slug
 *  missing_home_page     no page has slug ""                          path pages
 *  nav_target_missing    nav[i].pageSlug matches no page              path nav.<i>.pageSlug
 *  duplicate_section_id  a section id repeats anywhere in the site    path pages.<p>.sections.<s>.id
 * The SECOND and later occurrence is the one reported.
 */
export function crossRuleIssues(site: {
  nav: { pageSlug: string }[];
  pages: { id: string; slug: string; sections: { id: string }[] }[];
}): CrossRuleIssue[] {
  const out: CrossRuleIssue[] = [];
  const pageIds = new Set<string>();
  const slugs = new Set<string>();
  site.pages.forEach((p, i) => {
    if (pageIds.has(p.id)) out.push({ code: "duplicate_page_id", path: ["pages", i, "id"], message: "duplicate page id" });
    pageIds.add(p.id);
    if (slugs.has(p.slug)) out.push({ code: "duplicate_page_slug", path: ["pages", i, "slug"], message: "duplicate page slug" });
    slugs.add(p.slug);
  });
  if (!slugs.has("")) out.push({ code: "missing_home_page", path: ["pages"], message: 'a home page (slug "") is required' });
  site.nav.forEach((n, i) => {
    if (!slugs.has(n.pageSlug)) out.push({ code: "nav_target_missing", path: ["nav", i, "pageSlug"], message: "nav points to a missing page" });
  });
  const ids = new Set<string>();
  site.pages.forEach((p, pi) =>
    p.sections.forEach((s, si) => {
      if (ids.has(s.id)) out.push({ code: "duplicate_section_id", path: ["pages", pi, "sections", si, "id"], message: "section ids must be unique across the site" });
      ids.add(s.id);
    }),
  );
  return out;
}

export const SiteSpec = z
  .strictObject({
    /** Contract version of THIS document. Old documents are upgraded by `migrateToLatest` (migrate.ts). */
    schema_version: z.literal(1),
    /** Subdomain label: `<slug>.<sites-domain>`. */
    slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/),
    meta: z.strictObject({
      name: z.string().min(1).max(80),
      tagline: z.string().max(120).optional(),
      description: z.string().max(200).optional(),
      /** BCP-47, e.g. en, fr. */
      locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/).default("en"),
      currency: z.string().length(3).default("NGN"),
      logo: ImageRef.optional(),
    }),
    theme: Theme,
    nav: z
      .array(z.strictObject({ label: z.string().min(1).max(24), pageSlug: z.string().regex(/^[a-z0-9-]{0,40}$/) }))
      .max(7),
    /** Header call to action. */
    headerCta: Cta.optional(),
    contact: z.strictObject({
      /** Digits with country code, no plus, e.g. 2348012345678. */
      whatsapp: z.string().regex(/^[0-9]{8,15}$/).optional(),
      phone: z.string().max(24).optional(),
      email: z.string().email().max(120).optional(),
      address: z.string().max(200).optional(),
      hours: z.array(z.strictObject({ days: z.string().max(40), hours: z.string().max(40) })).max(7).default([]),
      social: z.array(z.strictObject({ network: z.enum(["instagram", "facebook", "x", "tiktok", "youtube", "linkedin"]), url: SafeUrl })).max(6).default([]),
    }),
    /** Luran chat widget: every generated site gets it. */
    chat: z.strictObject({
      enabled: z.boolean().default(true),
      tenantId: z.string().max(64).optional(),
      /** Public widget key (pk_...). Public by design; never a secret. */
      publicKey: z.string().max(80).optional(),
      greeting: z.string().max(160).optional(),
    }),
    /** Reserved for phase 3 (Paystack checkout). Nothing in the spike reads this. */
    commerce: z.strictObject({ checkout: z.boolean().default(false) }).default({ checkout: false }),
    footer: z.strictObject({ note: z.string().max(160).optional(), showPoweredBy: z.boolean().default(true) }).default({ showPoweredBy: true }),
    pages: z.array(Page).min(1).max(8),
  })
  .superRefine((site, ctx) => {
    for (const issue of crossRuleIssues(site)) {
      ctx.addIssue({ code: "custom", path: issue.path, message: issue.message, params: { code: issue.code } });
    }
  });
export type SiteSpec = z.infer<typeof SiteSpec>;
