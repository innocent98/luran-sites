/**
 * SiteSpec v1: THE CONTRACT.
 *
 * One schema, four consumers: the AI generator, the visual/chat editor, the renderer and
 * (later) the code exporter. Change it only with the lead's say-so: every stream builds
 * against it. Additive changes are fine if you tell the lead; breaking ones are not.
 *
 * Safety rules baked in (do not weaken):
 *  - No HTML, no scripts, no raw CSS anywhere. All text is plain text; React escapes it.
 *  - Every URL goes through `SafeUrl` / `SafeImageSrc` (https, relative, mailto, tel only).
 *  - Fonts and icons come from fixed allowlists, colours must be hex.
 *  - Every section has a stable `id` so edits address it by id, never by array index.
 */
import { z } from "zod";

// ---------- primitives ----------

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "hex colour like #1a2b3c");
const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, "lowercase slug id");

/** Links the site may render. No `javascript:`, `data:` or protocol-relative URLs. */
export const SafeUrl = z
  .string()
  .max(1000)
  .refine(
    (u) =>
      /^https:\/\/[^\s]+$/i.test(u) ||
      /^\/(?!\/)[^\s]*$/.test(u) ||
      /^#[a-z0-9_-]+$/i.test(u) ||
      /^mailto:[^\s]+$/i.test(u) ||
      /^tel:\+?[0-9 ()-]{5,24}$/.test(u),
    "must be an https URL, a /relative path, an #anchor, mailto: or tel:",
  );

/** Images the site may render: https or a relative path under /assets. */
export const SafeImageSrc = z
  .string()
  .max(1000)
  .refine(
    (u) => /^https:\/\/[^\s]+$/i.test(u) || /^\/(?!\/)[^\s]*$/.test(u),
    "must be an https URL or a /relative path",
  );

export const ImageRef = z.object({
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
  z.object({ kind: z.literal("link"), href: SafeUrl }),
  z.object({ kind: z.literal("whatsapp"), message: z.string().max(300).optional() }),
  z.object({ kind: z.literal("chat"), prompt: z.string().max(300).optional() }),
  z.object({ kind: z.literal("anchor"), sectionId: id }),
  z.object({ kind: z.literal("call") }),
]);
export type Action = z.infer<typeof Action>;

export const Cta = z.object({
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
]);

/**
 * `style` is the ART DIRECTION family, not just a colour scheme. It changes layout rhythm,
 * variant defaults, shape language and motion. The renderer must make the families look
 * genuinely different from each other.
 */
export const StyleFamily = z.enum(["atelier", "pulse", "bloom", "slate"]);

export const Theme = z.object({
  style: StyleFamily,
  fonts: FontPairing,
  palette: z.object({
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

export const Hero = z.object({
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

const Price = z.object({
  amount: z.number().nonnegative(),
  /** ISO 4217, e.g. NGN, USD. */
  currency: z.string().length(3),
});

export const ProductItem = z.object({
  id,
  name: z.string().min(1).max(80),
  description: z.string().max(240).optional(),
  price: Price.optional(),
  image: ImageRef.optional(),
  badge: z.string().max(24).optional(),
  /** Later: binds to a Luran offering by id so the catalogue stays live. */
  offeringId: z.string().max(64).optional(),
});

export const ProductGrid = z.object({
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

export const FeatureList = z.object({
  ...sectionBase,
  type: z.literal("feature_list"),
  variant: z.enum(["cards", "icons", "list"]),
  heading: z.string().min(1).max(90),
  subheading: z.string().max(220).optional(),
  items: z
    .array(z.object({ icon: IconName, title: z.string().min(1).max(60), body: z.string().max(200) }))
    .min(2)
    .max(8),
});

export const About = z.object({
  ...sectionBase,
  type: z.literal("about"),
  variant: z.enum(["split", "centered"]),
  heading: z.string().min(1).max(90),
  paragraphs: z.array(z.string().min(1).max(600)).min(1).max(4),
  image: ImageRef.optional(),
  stats: z.array(z.object({ value: z.string().max(16), label: z.string().max(40) })).max(4).default([]),
});

export const Gallery = z.object({
  ...sectionBase,
  type: z.literal("gallery"),
  variant: z.enum(["grid", "masonry", "strip"]),
  heading: z.string().max(90).optional(),
  images: z.array(ImageRef.extend({ caption: z.string().max(120).optional() })).min(3).max(12),
});

export const Testimonials = z.object({
  ...sectionBase,
  type: z.literal("testimonials"),
  variant: z.enum(["cards", "quote", "wall"]),
  heading: z.string().min(1).max(90),
  items: z
    .array(
      z.object({
        quote: z.string().min(1).max(300),
        author: z.string().min(1).max(60),
        role: z.string().max(60).optional(),
        rating: z.number().min(1).max(5).optional(),
      }),
    )
    .min(1)
    .max(8),
});

export const Faq = z.object({
  ...sectionBase,
  type: z.literal("faq"),
  variant: z.enum(["accordion", "two_column"]),
  heading: z.string().min(1).max(90),
  items: z.array(z.object({ q: z.string().min(1).max(160), a: z.string().min(1).max(500) })).min(2).max(12),
});

export const CtaBanner = z.object({
  ...sectionBase,
  type: z.literal("cta_banner"),
  variant: z.enum(["centered", "split"]),
  heading: z.string().min(1).max(90),
  body: z.string().max(220).optional(),
  cta: Cta,
  secondaryCta: Cta.optional(),
});

export const Contact = z.object({
  ...sectionBase,
  type: z.literal("contact"),
  variant: z.enum(["split", "card"]),
  heading: z.string().min(1).max(90),
  body: z.string().max(220).optional(),
  showMap: z.boolean().default(false),
  showHours: z.boolean().default(true),
  /** Contact values come from `site.contact`; this section only chooses how to show them. */
  showWhatsappButton: z.boolean().default(true),
  showChatButton: z.boolean().default(true),
});

/** Restaurant menu, salon services, price list, class timetable. */
export const PriceList = z.object({
  ...sectionBase,
  type: z.literal("price_list"),
  variant: z.enum(["columns", "list", "cards"]),
  heading: z.string().min(1).max(90),
  groups: z
    .array(
      z.object({
        title: z.string().min(1).max(60),
        items: z
          .array(
            z.object({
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
});

export const Stats = z.object({
  ...sectionBase,
  type: z.literal("stats"),
  variant: z.enum(["row", "cards"]),
  heading: z.string().max(90).optional(),
  items: z.array(z.object({ value: z.string().min(1).max(16), label: z.string().min(1).max(40) })).min(2).max(4),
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
]);
export type Section = z.infer<typeof Section>;
export type SectionType = Section["type"];

// ---------- pages and site ----------

export const Page = z.object({
  id,
  /** "" is the home page; otherwise a single path segment like "menu". */
  slug: z.string().regex(/^[a-z0-9-]{0,40}$/),
  title: z.string().min(1).max(80),
  description: z.string().max(200).optional(),
  sections: z.array(Section).min(1).max(20),
});
export type Page = z.infer<typeof Page>;

export const SiteSpec = z
  .object({
    version: z.literal(1),
    /** Subdomain label: `<slug>.<sites-domain>`. */
    slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/),
    meta: z.object({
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
      .array(z.object({ label: z.string().min(1).max(24), pageSlug: z.string().regex(/^[a-z0-9-]{0,40}$/) }))
      .max(7),
    /** Header call to action. */
    headerCta: Cta.optional(),
    contact: z.object({
      /** Digits with country code, no plus, e.g. 2348012345678. */
      whatsapp: z.string().regex(/^[0-9]{8,15}$/).optional(),
      phone: z.string().max(24).optional(),
      email: z.string().email().max(120).optional(),
      address: z.string().max(200).optional(),
      hours: z.array(z.object({ days: z.string().max(40), hours: z.string().max(40) })).max(7).default([]),
      social: z.array(z.object({ network: z.enum(["instagram", "facebook", "x", "tiktok", "youtube", "linkedin"]), url: SafeUrl })).max(6).default([]),
    }),
    /** Luran chat widget: every generated site gets it. */
    chat: z.object({
      enabled: z.boolean().default(true),
      tenantId: z.string().max(64).optional(),
      /** Public widget key (pk_...). Public by design; never a secret. */
      publicKey: z.string().max(80).optional(),
      greeting: z.string().max(160).optional(),
    }),
    /** Reserved for phase 3 (Paystack checkout). Nothing in the spike reads this. */
    commerce: z.object({ checkout: z.boolean().default(false) }).default({ checkout: false }),
    footer: z.object({ note: z.string().max(160).optional(), showPoweredBy: z.boolean().default(true) }).default({ showPoweredBy: true }),
    pages: z.array(Page).min(1).max(8),
  })
  .superRefine((site, ctx) => {
    const slugs = new Set<string>();
    site.pages.forEach((p, i) => {
      if (slugs.has(p.slug)) ctx.addIssue({ code: "custom", path: ["pages", i, "slug"], message: "duplicate page slug" });
      slugs.add(p.slug);
    });
    if (!slugs.has("")) ctx.addIssue({ code: "custom", path: ["pages"], message: "a home page (slug \"\") is required" });
    for (const [i, n] of site.nav.entries()) {
      if (!slugs.has(n.pageSlug)) ctx.addIssue({ code: "custom", path: ["nav", i, "pageSlug"], message: "nav points to a missing page" });
    }
    const ids = new Set<string>();
    site.pages.forEach((p, pi) =>
      p.sections.forEach((s, si) => {
        if (ids.has(s.id)) ctx.addIssue({ code: "custom", path: ["pages", pi, "sections", si, "id"], message: "section ids must be unique across the site" });
        ids.add(s.id);
      }),
    );
  });
export type SiteSpec = z.infer<typeof SiteSpec>;
