/**
 * BusinessBrief v1: what the generator is given. In production this is assembled from the
 * tenant's existing Luran data (business profile, offerings, KB, reviews) plus the user's prompt.
 * In the spike it comes from fixtures in `fixtures/briefs/*.json`.
 */
import { z } from "zod";
import { SafeImageSrc } from "./schema";

export const Blueprint = z.enum(["retail_store", "restaurant", "salon_services", "professional_services"]);
export type Blueprint = z.infer<typeof Blueprint>;

export const BusinessBrief = z.object({
  version: z.literal(1),
  /** The user's own words: what they asked the builder for. May be short or rambling. */
  userPrompt: z.string().min(1).max(4000),
  business: z.object({
    name: z.string().min(1).max(80),
    industry: z.string().max(80),
    description: z.string().max(1200),
    city: z.string().max(80).optional(),
    country: z.string().max(80).optional(),
    language: z.string().default("en"),
    currency: z.string().length(3).default("NGN"),
    /** Brand voice the owner asked for, free text: "warm", "luxury", "playful". */
    tone: z.string().max(120).optional(),
  }),
  brand: z.object({
    logoUrl: SafeImageSrc.optional(),
    /** Colours the owner already uses, hex. The generator should respect them. */
    colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(4).default([]),
  }),
  offerings: z
    .array(
      z.object({
        name: z.string().max(80),
        description: z.string().max(240).optional(),
        price: z.number().nonnegative().optional(),
        imageUrl: SafeImageSrc.optional(),
        category: z.string().max(60).optional(),
      }),
    )
    .max(40)
    .default([]),
  faqs: z.array(z.object({ q: z.string().max(160), a: z.string().max(500) })).max(20).default([]),
  reviews: z.array(z.object({ author: z.string().max(60), text: z.string().max(300), rating: z.number().min(1).max(5).optional() })).max(10).default([]),
  contact: z.object({
    whatsapp: z.string().regex(/^[0-9]{8,15}$/).optional(),
    phone: z.string().max(24).optional(),
    email: z.string().email().optional(),
    address: z.string().max(200).optional(),
    hours: z.array(z.object({ days: z.string(), hours: z.string() })).default([]),
    instagram: z.string().max(200).optional(),
  }),
  /** What the owner wants visitors to do: drives the primary CTA. */
  goals: z.array(z.enum(["sell", "book", "contact", "visit", "order_food"])).min(1).max(3),
  images: z.array(SafeImageSrc).max(20).default([]),
  /** Luran chat widget wiring, public values only. */
  chat: z.object({ tenantId: z.string().optional(), publicKey: z.string().optional() }).default({}),
});
export type BusinessBrief = z.infer<typeof BusinessBrief>;
