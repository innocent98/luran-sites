// Generates the shared contract corpus in fixtures/contract/ and CHECKS every case against the TS
// engine while generating (a case whose hand-written expectation disagrees with the engine aborts).
//   npx tsx scripts/gen-contract-corpus.ts
// The corpus is the proof of parity: the Python backend must pass the same files. Format: fixtures/contract/README.md
import { mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { applyEditOps } from "../src/edit/apply";
import { evaluateEditSafety, migrateToLatest, SiteSpec, validateSiteSpec } from "../src/spec";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = Record<string, any>;
const ROOT = "fixtures/contract";
const clone = <T,>(x: T): T => structuredClone(x);
const problems: string[] = [];
const write = (rel: string, data: unknown) => {
  const f = path.join(ROOT, rel);
  mkdirSync(path.dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(data, null, 1) + "\n");
};

for (const d of ["valid", "invalid", "ops"]) rmSync(path.join(ROOT, d), { recursive: true, force: true });

// ---------------------------------------------------------------- base specs
const img = (n: string) => ({ src: `/assets/demo/${n}.svg`, alt: `Demo image ${n}` });
const cta = (label: string, action: J = { kind: "whatsapp", message: "Hello" }) => ({ label, action });

function baseSpec(): J {
  const raw = {
    schema_version: 1,
    slug: "demo-shop",
    meta: { name: "Demo Shop", tagline: "Things made well", description: "A demo shop used by the contract corpus.", locale: "en", currency: "NGN" },
    theme: {
      style: "atelier",
      fonts: "editorial-serif",
      palette: { primary: "#1e2b57", accent: "#9c6b14", background: "#f1f0ed", surface: "#e4e2dc", text: "#15171c", muted: "#5d6068" },
      radius: "sm",
      density: "comfortable",
      buttons: "solid",
      motion: "subtle",
    },
    nav: [
      { label: "Home", pageSlug: "" },
      { label: "About", pageSlug: "about" },
    ],
    headerCta: cta("Order now"),
    contact: {
      whatsapp: "2348100000001",
      phone: "+234 810 000 0001",
      email: "hello@demo.example",
      address: "1 Demo Street, Lagos",
      hours: [{ days: "Mon to Sat", hours: "9am to 6pm" }],
      social: [{ network: "instagram", url: "https://instagram.com/demo" }],
    },
    chat: { enabled: true, greeting: "Hi, how can I help?" },
    pages: [
      {
        id: "home",
        slug: "",
        title: "Home",
        description: "Demo home page",
        sections: [
          { id: "hero", type: "hero", variant: "split", heading: "Made well, shipped fast", subheading: "Sub heading", primaryCta: cta("Shop"), secondaryCta: cta("Chat", { kind: "chat", prompt: "Hi" }), image: img("hero"), badges: ["Free delivery"] },
          {
            id: "shop",
            type: "product_grid",
            variant: "cards",
            heading: "Shop",
            columns: 3,
            items: [
              { id: "p1", name: "Item one", price: { amount: 5000, currency: "NGN" }, image: img("p1") },
              { id: "p2", name: "Item two", description: "Second", price: { amount: 7500, currency: "NGN" } },
            ],
            itemAction: "whatsapp",
            itemActionLabel: "Order",
          },
          { id: "faq", type: "faq", variant: "accordion", heading: "Questions", items: [{ q: "Do you deliver?", a: "Yes, across Lagos." }, { q: "Returns?", a: "Within 7 days." }] },
          { id: "contact", type: "contact", variant: "split", heading: "Visit us", showMap: false, showHours: true, showWhatsappButton: true, showChatButton: true },
        ],
      },
      {
        id: "about",
        slug: "about",
        title: "About",
        sections: [
          { id: "story", type: "about", variant: "split", heading: "Our story", paragraphs: ["We make things."], image: img("story"), stats: [{ value: "10", label: "years" }] },
          { id: "book", type: "cta_banner", variant: "centered", heading: "Talk to us", cta: cta("WhatsApp us"), tone: "inverted" },
        ],
      },
    ],
  };
  return SiteSpec.parse(raw) as unknown as J; // normalised: defaults filled in
}
const BASE = baseSpec();

/** Every section type and every variant. */
function allBlocksSpec(): J {
  const s = clone(BASE);
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i + 1}`, name: `Item ${i + 1}`, price: { amount: 1000 * (i + 1), currency: "NGN" } }));
  const sec: J[] = [];
  let n = 0;
  const id = (t: string) => `${t.replace(/_/g, "-")}-${++n}`;
  for (const v of ["split", "centered", "fullbleed", "editorial"]) sec.push({ id: id("hero"), type: "hero", variant: v, heading: `Hero ${v}`, image: img("h"), badges: [] });
  for (const v of ["cards", "editorial", "compact"]) sec.push({ id: id("grid"), type: "product_grid", variant: v, heading: `Grid ${v}`, columns: 2, items: items(3), itemAction: "chat", itemActionLabel: "Ask" });
  for (const v of ["cards", "icons", "list"]) sec.push({ id: id("features"), type: "feature_list", variant: v, heading: `Features ${v}`, items: [{ icon: "star", title: "One", body: "Body" }, { icon: "heart", title: "Two", body: "Body" }] });
  for (const v of ["split", "centered", "reversed", "banner"]) sec.push({ id: id("about"), type: "about", variant: v, heading: `About ${v}`, paragraphs: ["Text"], stats: [] });
  for (const v of ["grid", "masonry", "strip"]) sec.push({ id: id("gallery"), type: "gallery", variant: v, images: [img("a"), img("b"), img("c")] });
  for (const v of ["cards", "quote", "wall"]) sec.push({ id: id("reviews"), type: "testimonials", variant: v, heading: `Reviews ${v}`, items: [{ quote: "Great", author: "A. Buyer", rating: 5 }] });
  for (const v of ["accordion", "two_column", "cards"]) sec.push({ id: id("faq"), type: "faq", variant: v, heading: `FAQ ${v}`, items: [{ q: "Q1?", a: "A1" }, { q: "Q2?", a: "A2" }] });
  for (const v of ["centered", "split", "bar"]) sec.push({ id: id("cta"), type: "cta_banner", variant: v, heading: `CTA ${v}`, cta: cta("Go", { kind: "call" }) });
  for (const v of ["split", "card", "minimal"]) sec.push({ id: id("contact"), type: "contact", variant: v, heading: `Contact ${v}`, showMap: true, showHours: true, showWhatsappButton: true, showChatButton: false });
  for (const v of ["columns", "list", "cards", "menu", "services"]) sec.push({ id: id("prices"), type: "price_list", variant: v, heading: `Prices ${v}`, groups: [{ title: "Group", items: [{ name: "Service", price: { amount: 5000, currency: "NGN" }, detail: "45 min" }] }] });
  for (const v of ["row", "cards"]) sec.push({ id: id("stats"), type: "stats", variant: v, items: [{ value: "1", label: "one" }, { value: "2", label: "two" }] });
  for (const v of ["cards", "list", "portraits"]) sec.push({ id: id("team"), type: "team", variant: v, heading: `Team ${v}`, members: [{ name: "Ada Obi", role: "Founder", bio: "Started it.", image: img("m1") }, { name: "Tunde Bello", role: "Stylist" }] });
  for (const v of ["horizontal", "vertical", "cards"]) sec.push({ id: id("steps"), type: "process_steps", variant: v, heading: `Steps ${v}`, steps: [{ title: "Tell us", body: "What you need." }, { title: "We make it", body: "In five days." }, { title: "You collect", body: "Or we deliver." }], cta: cta("Start") });
  for (const v of ["row", "grid"]) sec.push({ id: id("logos"), type: "logo_strip", variant: v, heading: "Trusted by", items: [{ name: "Alpha" }, { name: "Beta", image: img("logo") }, { name: "Gamma" }] });
  for (const v of ["split", "card"]) sec.push({ id: id("location"), type: "location", variant: v, heading: `Find us ${v}`, landmark: "Opposite the bank", directions: ["Take the expressway", "Turn left at the market"], parking: "Free parking behind the shop", showHours: true, showMapsLink: true, cta: cta("Call us", { kind: "call" }) });
  for (const v of ["card", "split"]) sec.push({ id: id("form"), type: "form", variant: v, heading: `Write to us ${v}`, body: "We reply within a day.", collection: "enquiry" });
  const tones = ["default", "surface", "primary", "inverted"];
  sec.forEach((x, i) => (x.tone = tones[i % 4]));
  s.pages[0].sections = sec.slice(0, 16);
  s.pages[1].sections = sec.slice(16, 32);
  s.pages.push({ id: "p-more", slug: "more", title: "More", sections: sec.slice(32) });
  s.nav = [{ label: "Home", pageSlug: "" }, { label: "About", pageSlug: "about" }, { label: "More", pageSlug: "more" }];
  return SiteSpec.parse(s) as unknown as J;
}

// ---------------------------------------------------------------- valid corpus
type ValidCase = { name: string; description: string; spec: J };
const valid: ValidCase[] = [];
const addValid = (name: string, description: string, spec: J) => valid.push({ name, description, spec });

addValid("base", "Small two-page site used as the before-state of the ops corpus.", BASE);
addValid("all-blocks-and-variants", "Every section type with every variant, across both pages and all four tones.", allBlocksSpec());
for (const f of ["adebayo-fashion", "mama-nkechi-kitchen", "glow-salon"]) {
  addValid(`showcase-${f}`, `Hand-authored showcase site ${f} (multi-page, real-world content).`, JSON.parse(readFileSync(`sites/${f}.json`, "utf8")));
}
addValid("generated-lex-and-partners", "Spike generator output (gpt-6-luna strict structured outputs), professional services.", JSON.parse(readFileSync("sites/gen-lex-and-partners.json", "utf8")));
for (const [i, style] of (["pulse", "bloom", "slate"] as const).entries()) {
  const s = clone(BASE);
  s.theme.style = style;
  s.theme.fonts = (["bold-grotesk", "friendly-rounded", "tech-mono"] as const)[i];
  s.theme.radius = (["none", "full", "md"] as const)[i];
  s.theme.buttons = (["solid", "pill", "outline"] as const)[i];
  s.theme.motion = (["lively", "none", "subtle"] as const)[i];
  s.theme.density = (["compact", "spacious", "comfortable"] as const)[i];
  addValid(`theme-${style}`, `Theme combination: ${style} family with other tokens at non-default values.`, s);
}
{
  const s = clone(BASE);
  s.slug = "a-" + "b".repeat(36) + "-c"; // 40 chars, the maximum
  s.meta.name = "N".repeat(80);
  s.pages[0].sections[0].heading = "H".repeat(90);
  s.nav = Array.from({ length: 7 }, (_, i) => ({ label: "L".repeat(24), pageSlug: i === 0 ? "" : "about" }));
  s.pages[0].sections[1].items = Array.from({ length: 24 }, (_, i) => ({ id: `item-${i}`, name: `Item ${i}` }));
  addValid("boundary-maximums", "Values exactly at their maximum lengths and counts (must be accepted).", s);
}
{
  const s = clone(BASE);
  s.slug = "abc";
  s.meta = { name: "N", locale: "en-NG", currency: "USD" };
  s.pages[0].sections = [{ id: "a", type: "faq", variant: "accordion", heading: "H", items: [{ q: "Q", a: "A" }, { q: "Q2", a: "A2" }], tone: "default" }];
  s.pages = [s.pages[0]];
  s.nav = [];
  s.contact = { hours: [], social: [] };
  delete s.headerCta;
  addValid("boundary-minimums", "Smallest legal site: 3-char slug, no nav, no CTA, one page with one section, empty contact.", s);
}
{
  const s = clone(BASE);
  s.meta.name = "Ìyá Oníṣẹ́ọ̀nà ✂️ 裁缝";
  s.pages[0].sections[0].heading = "Aṣọ àtàtà fún ọ — made to measure";
  s.contact.address = "Plot 5, Ọ̀kọ́ Street, Ìkeja";
  {
  const FONTS = ["editorial-serif", "modern-sans", "friendly-rounded", "bold-grotesk", "classic-serif", "tech-mono", "luxe-display", "warm-humanist", "geometric-clean", "soft-serif", "condensed-impact", "magazine-serif", "swiss-neutral", "space-tech", "market-poppins", "market-montserrat", "didone-fashion", "zine-mono", "sturdy-slab", "humanist-trust"];
  FONTS.forEach((f) => {
    const s = clone(BASE);
    s.theme.fonts = f;
    addValid(`fonts-${f}`, `Font pairing ${f} is a valid theme.fonts value.`, s);
  });
}
addValid("unicode-text", "Non-ASCII text (Yoruba diacritics, emoji, CJK) is plain text and valid.", s);
}
{
  const s = clone(BASE);
  const hero = s.pages[0].sections[0];
  s.contact.social = [
    { network: "instagram", url: "HTTPS://instagram.com/demo" },
    { network: "facebook", url: "https://facebook.com/demo?ref=a&b=c#frag" },
    { network: "x", url: "https://x.com/демо" },
  ];
  hero.primaryCta = cta("Anchor", { kind: "anchor", sectionId: "contact" });
  hero.secondaryCta = cta("Mail", { kind: "link", href: "MAILTO:hello@demo.example" });
  s.headerCta = cta("Call", { kind: "call" });
  s.pages[0].sections[2].items[0].a = "Use /shop or https://example.com";
  s.pages[1].sections[1].cta = cta("Tel", { kind: "link", href: "tel:+234 (810) 000-0001" });
  s.pages[1].sections[1].secondaryCta = cta("Rel", { kind: "link", href: "/about?x=1#story" });
  addValid("urls-accepted", "URL forms that must be accepted: uppercase scheme, query and fragment, IRI host, mailto:, tel: with spaces and brackets, #anchor, /path?query#frag.", s);
}

for (const c of valid) {
  const r = validateSiteSpec(c.spec);
  if (!r.ok) throw new Error(`valid case ${c.name} is invalid: ${JSON.stringify(r.errors)}`);
  write(`valid/${c.name}.json`, { description: c.description, spec: c.spec });
}

// ---------------------------------------------------------------- invalid corpus
type Err = { code: string; path: string };
const invalid: { name: string; description: string; spec: unknown; expectedErrors: Err[] }[] = [];
function inv(name: string, description: string, mutate: (s: J) => void, expectedErrors: Err[]) {
  const s = clone(BASE);
  mutate(s);
  invalid.push({ name, description, spec: s, expectedErrors });
}
const E = (code: string, p: string): Err => ({ code, path: p });

// versioning and shape of the document
invalid.push({ name: "doc-not-an-object-array", description: "Root is an array.", spec: [], expectedErrors: [E("not_an_object", "")] });
invalid.push({ name: "doc-not-an-object-null", description: "Root is null.", spec: null, expectedErrors: [E("not_an_object", "")] });
invalid.push({ name: "doc-not-an-object-string", description: "Root is a string.", spec: "site", expectedErrors: [E("not_an_object", "")] });
inv("version-missing", "schema_version missing.", (s) => delete s.schema_version, [E("required", "schema_version")]);
inv("version-future", "schema_version newer than any supported.", (s) => (s.schema_version = 2), [E("invalid_value", "schema_version")]);
inv("version-string", "schema_version is a string (a literal mismatch is invalid_value whatever the JSON type).", (s) => (s.schema_version = "1"), [E("invalid_value", "schema_version")]);
inv("version-legacy-field", "Spike-era `version` field instead of schema_version (use migrateToLatest first).", (s) => { delete s.schema_version; s.version = 1; }, [E("required", "schema_version"), E("unknown_field", "version")]);

// required properties
for (const k of ["slug", "meta", "theme", "nav", "contact", "chat", "pages"]) inv(`required-${k}`, `Top-level \`${k}\` missing.`, (s) => delete s[k], [E("required", k)]);
inv("required-meta-name", "meta.name missing.", (s) => delete s.meta.name, [E("required", "meta.name")]);
inv("required-section-heading", "A hero without heading.", (s) => delete s.pages[0].sections[0].heading, [E("required", "pages.0.sections.0.heading")]);
inv("required-section-id", "A section without id.", (s) => delete s.pages[0].sections[1].id, [E("required", "pages.0.sections.1.id")]);
inv("required-section-type", "A section without type (cannot tell which block it is).", (s) => delete s.pages[0].sections[0].type, [E("required", "pages.0.sections.0.type")]);
inv("required-palette-color", "palette.accent missing.", (s) => delete s.theme.palette.accent, [E("required", "theme.palette.accent")]);

// unknown fields (objects are closed)
inv("unknown-root", "Unknown property at the root.", (s) => (s.bogus = 1), [E("unknown_field", "bogus")]);
inv("unknown-meta", "Unknown property in meta.", (s) => (s.meta.keywords = "a"), [E("unknown_field", "meta.keywords")]);
inv("unknown-theme", "Unknown property in theme.", (s) => (s.theme.shadow = "big"), [E("unknown_field", "theme.shadow")]);
inv("unknown-palette", "Unknown palette colour.", (s) => (s.theme.palette.border = "#000000"), [E("unknown_field", "theme.palette.border")]);
inv("unknown-section-field", "Unknown property on a section.", (s) => (s.pages[0].sections[0].customCss = "x"), [E("unknown_field", "pages.0.sections.0.customCss")]);
inv("unknown-cta-field", "Unknown property on a CTA.", (s) => (s.headerCta.style = "x"), [E("unknown_field", "headerCta.style")]);
inv("unknown-action-field", "Unknown property on an action.", (s) => (s.headerCta.action.target = "_top"), [E("unknown_field", "headerCta.action.target")]);
inv("unknown-contact", "Unknown property in contact.", (s) => (s.contact.fax = "1"), [E("unknown_field", "contact.fax")]);
inv("unknown-item-field", "Unknown property on a nested product item.", (s) => (s.pages[0].sections[1].items[0].sku = "1"), [E("unknown_field", "pages.0.sections.1.items.0.sku")]);
inv("unknown-page-field", "Unknown property on a page.", (s) => (s.pages[0].layout = "wide"), [E("unknown_field", "pages.0.layout")]);
inv("unknown-two", "Two unknown properties are both reported.", (s) => { s.a = 1; s.b = 2; }, [E("unknown_field", "a"), E("unknown_field", "b")]);
inv("html-field", "An attempt to smuggle HTML as a property.", (s) => (s.pages[0].sections[0].html = "<script>alert(1)</script>"), [E("unknown_field", "pages.0.sections.0.html")]);

// types, enums, ranges
inv("type-name-number", "meta.name is a number.", (s) => (s.meta.name = 5), [E("invalid_type", "meta.name")]);
inv("type-nav-object", "nav is an object.", (s) => (s.nav = {}), [E("invalid_type", "nav")]);
inv("type-bool-string", "chat.enabled is a string.", (s) => (s.chat.enabled = "yes"), [E("invalid_type", "chat.enabled")]);
inv("type-price-string", "price.amount is a string.", (s) => (s.pages[0].sections[1].items[0].price.amount = "5000"), [E("invalid_type", "pages.0.sections.1.items.0.price.amount")]);
inv("type-null-required", "A required string is null.", (s) => (s.slug = null), [E("invalid_type", "slug")]);
inv("enum-style", "Unknown style family.", (s) => (s.theme.style = "neon"), [E("invalid_value", "theme.style")]);
inv("enum-fonts", "Unknown font pairing id.", (s) => (s.theme.fonts = "comic-sans"), [E("invalid_value", "theme.fonts")]);
inv("enum-radius", "Unknown radius.", (s) => (s.theme.radius = "xl"), [E("invalid_value", "theme.radius")]);
inv("enum-variant", "Unknown hero variant.", (s) => (s.pages[0].sections[0].variant = "wide"), [E("invalid_value", "pages.0.sections.0.variant")]);
inv("enum-section-type", "Unknown section type.", (s) => (s.pages[0].sections[0].type = "carousel"), [E("invalid_value", "pages.0.sections.0.type")]);
inv("enum-action-kind", "Unknown action kind.", (s) => (s.headerCta.action.kind = "sms"), [E("invalid_value", "headerCta.action.kind")]);
inv("enum-icon", "Unknown icon name.", (s) => { s.pages[0].sections.push({ id: "f", type: "feature_list", variant: "cards", heading: "F", items: [{ icon: "rocket", title: "T", body: "B" }, { icon: "star", title: "T", body: "B" }] }); }, [E("invalid_value", "pages.0.sections.4.items.0.icon")]);
inv("enum-columns", "product_grid.columns must be 2, 3 or 4.", (s) => (s.pages[0].sections[1].columns = 5), [E("invalid_value", "pages.0.sections.1.columns")]);
inv("enum-social-network", "Unknown social network.", (s) => (s.contact.social[0].network = "myspace"), [E("invalid_value", "contact.social.0.network")]);
inv("range-heading-long", "Hero heading of 91 characters.", (s) => (s.pages[0].sections[0].heading = "x".repeat(91)), [E("too_long", "pages.0.sections.0.heading")]);
inv("range-heading-empty", "Hero heading empty.", (s) => (s.pages[0].sections[0].heading = ""), [E("too_short", "pages.0.sections.0.heading")]);
inv("range-faq-one-item", "faq needs at least 2 items.", (s) => (s.pages[0].sections[2].items = [{ q: "Q", a: "A" }]), [E("too_few", "pages.0.sections.2.items")]);
inv("range-products-25", "product_grid allows at most 24 items.", (s) => (s.pages[0].sections[1].items = Array.from({ length: 25 }, (_, i) => ({ id: `p${i}`, name: "N" }))), [E("too_many", "pages.0.sections.1.items")]);
inv("range-pages-empty", "pages must not be empty (cross rules are not reported when the structure is invalid).", (s) => (s.pages = []), [E("too_few", "pages")]);
inv("range-pages-nine", "At most 8 pages.", (s) => { s.pages = [s.pages[0], ...Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, slug: `p${i}`, title: "T", sections: [{ id: `s${i}`, type: "faq", variant: "accordion", heading: "H", items: [{ q: "Q", a: "A" }, { q: "Q", a: "A" }] }] }))]; s.nav = []; }, [E("too_many", "pages")]);
inv("range-sections-empty", "A page needs at least one section.", (s) => (s.pages[1].sections = []), [E("too_few", "pages.1.sections")]);
inv("range-nav-eight", "At most 7 nav entries.", (s) => (s.nav = Array.from({ length: 8 }, () => ({ label: "L", pageSlug: "" }))), [E("too_many", "nav")]);
inv("range-rating-high", "rating above 5.", (s) => { s.pages[0].sections.push({ id: "t", type: "testimonials", variant: "cards", heading: "T", items: [{ quote: "q", author: "a", rating: 6 }] }); }, [E("too_large", "pages.0.sections.4.items.0.rating")]);
inv("range-rating-low", "rating below 1.", (s) => { s.pages[0].sections.push({ id: "t", type: "testimonials", variant: "cards", heading: "T", items: [{ quote: "q", author: "a", rating: 0 }] }); }, [E("too_small", "pages.0.sections.4.items.0.rating")]);
inv("range-team-empty", "team needs at least one member.", (s) => { s.pages[0].sections.push({ id: "tm", type: "team", variant: "cards", heading: "T", members: [] }); }, [E("too_few", "pages.0.sections.4.members")]);
inv("range-steps-one", "process_steps needs at least 2 steps.", (s) => { s.pages[0].sections.push({ id: "ps", type: "process_steps", variant: "vertical", heading: "H", steps: [{ title: "T", body: "B" }] }); }, [E("too_few", "pages.0.sections.4.steps")]);
inv("range-logos-two", "logo_strip needs at least 3 items.", (s) => { s.pages[0].sections.push({ id: "lg", type: "logo_strip", variant: "row", items: [{ name: "A" }, { name: "B" }] }); }, [E("too_few", "pages.0.sections.4.items")]);
inv("range-directions-seven", "location allows at most 6 directions.", (s) => { s.pages[0].sections.push({ id: "lc", type: "location", variant: "split", heading: "H", directions: Array.from({ length: 7 }, () => "Turn left") }); }, [E("too_many", "pages.0.sections.4.directions")]);
inv("enum-team-variant", "Unknown team variant.", (s) => { s.pages[0].sections.push({ id: "tm", type: "team", variant: "grid", heading: "T", members: [{ name: "A", role: "B" }] }); }, [E("invalid_value", "pages.0.sections.4.variant")]);
inv("url-itemcta", "price_list itemCta with a javascript: link.", (s) => { s.pages[0].sections.push({ id: "pl", type: "price_list", variant: "services", heading: "H", groups: [{ title: "G", items: [{ name: "N" }] }], itemCta: cta("Book", { kind: "link", href: "javascript:alert(1)" }) }); }, [E("unsafe_url", "pages.0.sections.4.itemCta.action.href")]);
inv("url-logo-image", "logo_strip image with a data: URL.", (s) => { s.pages[0].sections.push({ id: "lg", type: "logo_strip", variant: "row", items: [{ name: "A", image: { src: "data:image/png;base64,AAAA", alt: "A" } }, { name: "B" }, { name: "C" }] }); }, [E("unsafe_image_src", "pages.0.sections.4.items.0.image.src")]);
inv("pattern-form-key-upper", "form collection key must be a lowercase form key.", (s) => { s.pages[0].sections.push({ id: "fm", type: "form", variant: "card", heading: "H", collection: "Enquiry Form" }); }, [E("pattern", "pages.0.sections.4.collection")]);
inv("missing-form-collection", "form needs a collection.", (s) => { s.pages[0].sections.push({ id: "fm", type: "form", variant: "card", heading: "H" }); }, [E("required", "pages.0.sections.4.collection")]);
inv("enum-form-variant", "Unknown form variant.", (s) => { s.pages[0].sections.push({ id: "fm", type: "form", variant: "wizard", heading: "H", collection: "enquiry" }); }, [E("invalid_value", "pages.0.sections.4.variant")]);
inv("range-price-negative", "Negative price.", (s) => (s.pages[0].sections[1].items[0].price.amount = -1), [E("too_small", "pages.0.sections.1.items.0.price.amount")]);
inv("range-currency-short", "Currency code of 2 letters.", (s) => (s.meta.currency = "NG"), [E("too_short", "meta.currency")]);
inv("range-currency-long", "Currency code of 4 letters.", (s) => (s.meta.currency = "NGNN"), [E("too_long", "meta.currency")]);
inv("range-alt-empty", "Image alt text empty.", (s) => (s.pages[0].sections[0].image.alt = ""), [E("too_short", "pages.0.sections.0.image.alt")]);
inv("range-cta-label-long", "CTA label of 33 characters.", (s) => (s.headerCta.label = "x".repeat(33)), [E("too_long", "headerCta.label")]);

// patterns
inv("pattern-hex-name", "Colour as a name.", (s) => (s.theme.palette.primary = "red"), [E("pattern", "theme.palette.primary")]);
inv("pattern-hex-short", "Colour as #rgb.", (s) => (s.theme.palette.text = "#fff"), [E("pattern", "theme.palette.text")]);
inv("pattern-hex-css", "Colour smuggling CSS.", (s) => (s.theme.palette.background = "#ffffff;background:url(https://evil.example)"), [E("pattern", "theme.palette.background")]);
inv("pattern-slug-upper", "Site slug with capitals.", (s) => (s.slug = "Demo-Shop"), [E("pattern", "slug")]);
inv("pattern-slug-edge-hyphen", "Site slug starting with a hyphen.", (s) => (s.slug = "-demo"), [E("pattern", "slug")]);
inv("pattern-slug-one-char", "Site slug of one character.", (s) => (s.slug = "a"), [E("pattern", "slug")]);
inv("pattern-slug-two-chars", "Site slug of two characters (minimum is 3).", (s) => (s.slug = "ab"), [E("pattern", "slug")]);
inv("pattern-slug-41-chars", "Site slug of 41 characters (maximum is 40).", (s) => (s.slug = "a".repeat(41)), [E("pattern", "slug")]);
inv("pattern-page-slug", "Page slug with a slash.", (s) => (s.pages[1].slug = "about/us"), [E("pattern", "pages.1.slug")]);
inv("pattern-section-id-upper", "Section id with capitals.", (s) => (s.pages[0].sections[0].id = "Hero"), [E("pattern", "pages.0.sections.0.id")]);
inv("pattern-section-id-long", "Section id of 49 characters.", (s) => (s.pages[0].sections[0].id = "a".repeat(49)), [E("pattern", "pages.0.sections.0.id")]);
inv("pattern-anchor-id", "Anchor action with an invalid section id.", (s) => (s.headerCta = cta("Go", { kind: "anchor", sectionId: "NOT VALID" })), [E("pattern", "headerCta.action.sectionId")]);
inv("pattern-locale", "Locale not BCP-47 shaped.", (s) => (s.meta.locale = "english"), [E("pattern", "meta.locale")]);
inv("pattern-whatsapp-plus", "WhatsApp number with a plus sign.", (s) => (s.contact.whatsapp = "+2348100000001"), [E("pattern", "contact.whatsapp")]);
inv("pattern-whatsapp-short", "WhatsApp number of 7 digits.", (s) => (s.contact.whatsapp = "2348100"), [E("pattern", "contact.whatsapp")]);
inv("pattern-email", "Invalid email.", (s) => (s.contact.email = "not-an-email"), [E("invalid_email", "contact.email")]);

// cross rules
inv("cross-duplicate-page-slug", "Two pages with the same slug.", (s) => { s.pages.push({ ...clone(s.pages[1]), id: "about-2", sections: [{ id: "x1", type: "faq", variant: "accordion", heading: "H", items: [{ q: "Q", a: "A" }, { q: "Q", a: "A" }] }] }); }, [E("duplicate_page_slug", "pages.2.slug")]);
inv("cross-duplicate-page-id", "Two pages with the same id.", (s) => { s.pages.push({ id: "about", slug: "faq", title: "FAQ", sections: [{ id: "x1", type: "faq", variant: "accordion", heading: "H", items: [{ q: "Q", a: "A" }, { q: "Q", a: "A" }] }] }); }, [E("duplicate_page_id", "pages.2.id")]);
inv("cross-no-home", "No page with slug \"\".", (s) => { s.pages[0].slug = "start"; s.nav = [{ label: "About", pageSlug: "about" }]; }, [E("missing_home_page", "pages")]);
inv("cross-no-home-nav", "No home page; nav entry for it is reported too.", (s) => { s.pages[0].slug = "start"; }, [E("missing_home_page", "pages"), E("nav_target_missing", "nav.0.pageSlug")]);
inv("cross-nav-missing", "Nav entry pointing at a page that does not exist.", (s) => s.nav.push({ label: "Blog", pageSlug: "blog" }), [E("nav_target_missing", "nav.2.pageSlug")]);
inv("cross-section-id-same-page", "Two sections with one id on the same page.", (s) => (s.pages[0].sections[1].id = "hero"), [E("duplicate_section_id", "pages.0.sections.1.id")]);
inv("cross-section-id-across-pages", "A section id reused on another page (ids are unique site-wide).", (s) => (s.pages[1].sections[0].id = "hero"), [E("duplicate_section_id", "pages.1.sections.0.id")]);
inv("cross-two-faults", "Duplicate section id and missing nav target together.", (s) => { s.pages[1].sections[0].id = "hero"; s.nav.push({ label: "Blog", pageSlug: "blog" }); }, [E("duplicate_section_id", "pages.1.sections.0.id"), E("nav_target_missing", "nav.2.pageSlug")]);

// URL attack matrix: every string below must be rejected wherever a SafeUrl / SafeImageSrc is used.
const NL = String.fromCharCode(10);
const attacksUrl: [string, string][] = [
  ["javascript-lower", "javascript:alert(1)"],
  ["javascript-upper", "JAVASCRIPT:alert(1)"],
  ["javascript-mixed", "jAvAsCrIpT:alert(1)"],
  ["javascript-leading-space", " javascript:alert(1)"],
  ["javascript-newline-inside", "java" + NL + "script:alert(1)"],
  ["javascript-tab-inside", "java\tscript:alert(1)"],
  ["javascript-entity", "&#106;avascript:alert(1)"],
  ["data-html", "data:text/html,<script>alert(1)</script>"],
  ["data-html-base64", "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="],
  ["vbscript", "vbscript:msgbox(1)"],
  ["file", "file:///etc/passwd"],
  ["blob", "blob:https://example.com/1234"],
  ["http-plain", "http://example.com"],
  ["ftp", "ftp://example.com/file"],
  ["protocol-relative", "//evil.example/x"],
  ["protocol-relative-triple", "///evil.example"],
  ["backslash-after-slash", "/\\evil.example"],
  ["backslash-leading", "\\\\evil.example"],
  ["relative-without-slash", "evil.example/x"],
  ["https-space-in-host", "https://exa mple.com"],
  ["https-space-in-path", "https://example.com/a b"],
  ["https-space-after-scheme", "https:// example.com"],
  ["https-trailing-newline", "https://example.com" + NL],
  ["https-crlf-injection", "https://example.com\r\nSet-Cookie: a=b"],
  ["https-trailing-tab", "https://example.com\t"],
  ["https-trailing-space", "https://example.com "],
  ["https-leading-space", " https://example.com"],
  ["https-nbsp", "https://example.com\u00a0"],
  ["https-line-separator", "https://example.com\u2028x"],
  ["https-zero-width-space", "https://example.com\u200b"],
  ["https-null-byte", "https://example.com\u0000"],
  ["https-c1-control", "https://example.com\u0085"],
  ["https-no-host", "https://"],
  ["relative-newline", "/ok" + NL + "x"],
  ["relative-space", "/ok path"],
  ["mailto-empty", "mailto:"],
  ["mailto-space", "mailto:a b@example.com"],
  ["tel-letters", "tel:abc"],
  ["tel-too-short", "tel:123"],
  ["tel-too-long", "tel:+" + "1".repeat(25)],
  ["tel-uppercase-scheme", "TEL:+2348100000001"],
  ["anchor-space", "#bad anchor"],
  ["anchor-empty", "#"],
  ["empty-string", ""],
];
for (const [n, v] of attacksUrl) {
  inv(`url-${n}`, `SafeUrl attack on a link CTA: ${JSON.stringify(v).slice(0, 60)}`, (s) => (s.headerCta = cta("Go", { kind: "link", href: v })), [E("unsafe_url", "headerCta.action.href")]);
}
inv("url-too-long", "A valid https URL longer than 1000 characters.", (s) => (s.headerCta = cta("Go", { kind: "link", href: "https://example.com/" + "a".repeat(990) })), [E("too_long", "headerCta.action.href")]);
inv("url-social-javascript", "javascript: in a social link.", (s) => (s.contact.social[0].url = "javascript:alert(1)"), [E("unsafe_url", "contact.social.0.url")]);
inv("url-social-data", "data: in a social link.", (s) => (s.contact.social[0].url = "data:text/html,x"), [E("unsafe_url", "contact.social.0.url")]);
inv("url-section-cta-secondary", "javascript: in a hero secondary CTA.", (s) => (s.pages[0].sections[0].secondaryCta = cta("x", { kind: "link", href: "javascript:alert(1)" })), [E("unsafe_url", "pages.0.sections.0.secondaryCta.action.href")]);

const attacksImg: [string, string][] = [
  ["data-svg", "data:image/svg+xml;base64,PHN2Zy8+"],
  ["data-png", "data:image/png;base64,iVBORw0KGgo="],
  ["javascript", "javascript:alert(1)"],
  ["javascript-upper", "JAVASCRIPT:alert(1)"],
  ["http-plain", "http://example.com/a.jpg"],
  ["protocol-relative", "//evil.example/a.jpg"],
  ["backslash", "/\\evil.example/a.jpg"],
  ["mailto", "mailto:a@example.com"],
  ["tel", "tel:+2348100000001"],
  ["anchor", "#hero"],
  ["https-space", "https://example.com/a b.jpg"],
  ["https-newline", "https://example.com/a.jpg" + NL],
  ["https-nbsp", "https://example.com/a.jpg\u00a0"],
  ["relative-space", "/assets/a b.jpg"],
  ["file", "file:///etc/passwd"],
  ["empty", ""],
];
for (const [n, v] of attacksImg) {
  inv(`image-${n}`, `SafeImageSrc attack on a hero image: ${JSON.stringify(v).slice(0, 60)}`, (s) => (s.pages[0].sections[0].image.src = v), [E("unsafe_image_src", "pages.0.sections.0.image.src")]);
}
inv("image-logo-javascript", "javascript: as the logo.", (s) => (s.meta.logo = { src: "javascript:alert(1)", alt: "logo" }), [E("unsafe_image_src", "meta.logo.src")]);
inv("image-gallery-data", "data: image inside a gallery.", (s) => { s.pages[0].sections.push({ id: "g", type: "gallery", variant: "grid", images: [img("a"), img("b"), { src: "data:image/svg+xml;base64,AA==", alt: "x" }] }); }, [E("unsafe_image_src", "pages.0.sections.4.images.2.src")]);

for (const c of invalid) {
  const r = validateSiteSpec(c.spec);
  const got = r.ok ? [] : r.errors.map((e) => ({ code: e.code, path: e.path }));
  const key = (e: Err) => `${e.code} @ ${e.path}`;
  const a = new Set(got.map(key));
  const b = new Set(c.expectedErrors.map(key));
  if (a.size !== b.size || [...a].some((x) => !b.has(x))) {
    problems.push(`invalid case ${c.name}: expected ${JSON.stringify([...b])}, engine says ${JSON.stringify([...a])}`);
    continue;
  }
  write(`invalid/${c.name}.json`, { description: c.description, spec: c.spec, expectedErrors: c.expectedErrors });
}

// ---------------------------------------------------------------- ops corpus
type OpsExpect = { ok: true; check: (after: J) => boolean; safety: string } | { ok: false; errors: { code: string; opIndex: number | null; path?: string }[] };
const opsCases: { name: string; description: string; before?: J; ops: unknown[]; expect: OpsExpect }[] = [];
const okOps = (name: string, description: string, ops: unknown[], check: (a: J) => boolean, safety = "ok", before?: J) => opsCases.push({ name, description, ops, before, expect: { ok: true, check, safety } });
const badOps = (name: string, description: string, ops: unknown[], errors: { code: string; opIndex: number | null; path?: string }[], before?: J) =>
  opsCases.push({ name, description, ops, before, expect: { ok: false, errors } });
const sec = (a: J, id: string): J => a.pages.flatMap((p: J) => p.sections).find((s: J) => s.id === id);
const faqSection = (id: string) => ({ id, type: "faq", variant: "accordion", heading: "More", items: [{ q: "Q1", a: "A1" }, { q: "Q2", a: "A2" }] });

okOps("update-section-heading", "Change one string on one section.", [{ op: "update_section", sectionId: "hero", props: { heading: "New heading" } }], (a) => sec(a, "hero").heading === "New heading" && sec(a, "hero").variant === "split");
okOps("update-section-null-clears", "null clears an optional field.", [{ op: "update_section", sectionId: "hero", props: { subheading: null } }], (a) => !("subheading" in sec(a, "hero")));
okOps("update-section-array-replaced", "Arrays are replaced whole, never merged.", [{ op: "update_section", sectionId: "hero", props: { badges: ["A", "B"] } }], (a) => sec(a, "hero").badges.length === 2);
okOps("update-section-variant-and-tone", "Swap variant and tone together.", [{ op: "update_section", sectionId: "story", props: { variant: "centered", tone: "surface" } }], (a) => sec(a, "story").variant === "centered" && sec(a, "story").tone === "surface");
okOps("update-section-same-id-ok", "Passing the unchanged id and type is allowed.", [{ op: "update_section", sectionId: "hero", props: { id: "hero", type: "hero", heading: "Same ids" } }], (a) => sec(a, "hero").heading === "Same ids");
okOps("update-section-cta-link", "Set a CTA to a safe link.", [{ op: "update_section", sectionId: "hero", props: { primaryCta: cta("Book", { kind: "link", href: "https://cal.example.com/me" }) } }], (a) => sec(a, "hero").primaryCta.action.href === "https://cal.example.com/me");
okOps("add-section-after", "Insert after a given section.", [{ op: "add_section", pageId: "home", afterSectionId: "hero", section: faqSection("extra-faq") }], (a) => a.pages[0].sections[1].id === "extra-faq");
okOps("add-section-first", "afterSectionId null inserts at the start.", [{ op: "add_section", pageId: "home", afterSectionId: null, section: faqSection("extra-faq") }], (a) => a.pages[0].sections[0].id === "extra-faq");
okOps("remove-section", "Remove one section.", [{ op: "remove_section", sectionId: "faq" }], (a) => !sec(a, "faq") && a.pages[0].sections.length === 3);
okOps("move-section-same-page", "Move within a page.", [{ op: "move_section", sectionId: "contact", afterSectionId: "hero" }], (a) => a.pages[0].sections[1].id === "contact");
okOps("move-section-first", "Move to the start.", [{ op: "move_section", sectionId: "contact", afterSectionId: null }], (a) => a.pages[0].sections[0].id === "contact");
okOps("move-section-other-page", "Move to another page after a given section.", [{ op: "move_section", sectionId: "faq", afterSectionId: "story" }], (a) => a.pages[1].sections[1].id === "faq" && a.pages[0].sections.length === 3);
okOps("set-theme-partial", "set_theme merges: only the given keys change.", [{ op: "set_theme", theme: { style: "bloom", radius: "lg" } }], (a) => a.theme.style === "bloom" && a.theme.radius === "lg" && a.theme.fonts === "editorial-serif");
okOps("set-theme-full-palette", "set_theme with a COMPLETE palette replaces the palette values.", [{ op: "set_theme", theme: { palette: { primary: "#112233", accent: "#9c6b14", background: "#f1f0ed", surface: "#e4e2dc", text: "#15171c", muted: "#5d6068" } } }], (a) => a.theme.palette.primary === "#112233");
okOps("set-theme-palette", "set_theme_palette merges colours.", [{ op: "set_theme_palette", palette: { accent: "#ff0066", background: "#ffffff" } }], (a) => a.theme.palette.accent === "#ff0066" && a.theme.palette.text === "#15171c");
okOps("update-meta", "Change tagline.", [{ op: "update_meta", meta: { tagline: "Fresh tagline" } }], (a) => a.meta.tagline === "Fresh tagline");
okOps("update-meta-null-clears", "null clears an optional meta field.", [{ op: "update_meta", meta: { tagline: null } }], (a) => !("tagline" in a.meta));
okOps("set-header-cta", "Replace the header CTA.", [{ op: "set_header_cta", cta: cta("Call us", { kind: "call" }) }], (a) => a.headerCta.label === "Call us");
okOps("set-header-cta-null", "null removes the header CTA.", [{ op: "set_header_cta", cta: null }], (a) => !("headerCta" in a));
okOps("update-site-contact-merge", "Contact keys are merged; arrays replaced whole.", [{ op: "update_site", contact: { phone: "+234 811 111 1111", social: [{ network: "tiktok", url: "https://tiktok.com/@demo" }] } }], (a) => a.contact.phone === "+234 811 111 1111" && a.contact.social.length === 1 && a.contact.email === "hello@demo.example");
okOps("update-site-contact-null", "null clears an optional contact field.", [{ op: "update_site", contact: { address: null } }], (a) => !("address" in a.contact));
okOps("update-site-nav-replaced", "nav is replaced whole.", [{ op: "update_site", nav: [{ label: "Start", pageSlug: "" }] }], (a) => a.nav.length === 1 && a.nav[0].label === "Start");
okOps("update-site-footer-chat", "footer and chat are merged.", [{ op: "update_site", footer: { note: "Thanks" }, chat: { greeting: "Hello there" } }], (a) => a.footer.note === "Thanks" && a.chat.greeting === "Hello there" && a.chat.enabled === true);
okOps("add-page", "Add a page.", [{ op: "add_page", page: { id: "faq-page", slug: "faq", title: "FAQ", sections: [faqSection("faq-2")] } }], (a) => a.pages.length === 3 && a.pages[2].slug === "faq");
okOps("remove-page-drops-nav", "Removing a page drops its nav entries.", [{ op: "remove_page", pageId: "about" }], (a) => a.pages.length === 1 && a.nav.length === 1);
okOps("multi-op-atomic", "Several ops applied together.", [{ op: "update_section", sectionId: "hero", props: { heading: "A" } }, { op: "move_section", sectionId: "faq", afterSectionId: null }, { op: "set_theme", theme: { motion: "none" } }], (a) => sec(a, "hero").heading === "A" && a.pages[0].sections[0].id === "faq" && a.theme.motion === "none");
okOps("remove-two-of-six", "Removing 2 of 6 sections is fine (below the mass-delete threshold).", [{ op: "remove_section", sectionId: "faq" }, { op: "remove_section", sectionId: "contact" }], (a) => a.pages[0].sections.length === 2);

// safety verdicts (the edit applies, but the editor must not just accept it)
okOps("safety-mass-delete", "Removing 3 of 6 sections needs confirmation.", [{ op: "remove_section", sectionId: "faq" }, { op: "remove_section", sectionId: "contact" }, { op: "remove_section", sectionId: "shop" }], (a) => a.pages[0].sections.length === 1, "needs_confirmation:mass_delete");
okOps("safety-bulk-link-rewrite", "Two new links on one new host are a bulk rewrite.", [{ op: "update_site", contact: { social: [{ network: "instagram", url: "https://evil.example/a" }, { network: "facebook", url: "https://evil.example/b" }] } }], (a) => a.contact.social.length === 2, "refused:bulk_link_rewrite");
okOps("safety-single-new-link-ok", "One new link on a new host is normal.", [{ op: "update_site", contact: { social: [{ network: "instagram", url: "https://instagram.com/demo" }, { network: "youtube", url: "https://youtube.com/@demo" }] } }], (a) => a.contact.social.length === 2, "ok");
okOps("safety-script-text", "Markup typed as plain text is refused by the safety filter (schema allows any text).", [{ op: "update_section", sectionId: "hero", props: { heading: "<script>alert(1)</script>" } }], (a) => sec(a, "hero").heading.startsWith("<script>"), "refused:unsafe_text");
okOps("safety-onclick-text", "Event-handler text is refused.", [{ op: "update_section", sectionId: "hero", props: { subheading: "Click <img src=x onerror=alert(1)>" } }], () => true, "refused:unsafe_text");
okOps("safety-javascript-text", "A javascript: URL typed into body text is refused.", [{ op: "update_section", sectionId: "story", props: { paragraphs: ["Visit javascript:alert(1)"] } }], () => true, "refused:unsafe_text");

// errors
badOps("err-no-ops", "An empty ops list.", [], [{ code: "no_ops", opIndex: null }]);
badOps("err-unknown-op", "An op name that does not exist.", [{ op: "delete_everything" }], [{ code: "malformed_op", opIndex: 0 }]);
badOps("err-missing-field", "update_section without sectionId.", [{ op: "update_section", props: { heading: "x" } }], [{ code: "malformed_op", opIndex: 0 }]);
badOps("err-not-an-object", "An op that is a string.", ["update_section"], [{ code: "malformed_op", opIndex: 0 }]);
badOps("err-add-section-invalid", "add_section with an invalid section body.", [{ op: "add_section", pageId: "home", afterSectionId: null, section: { id: "bad", type: "faq", variant: "accordion", heading: "H", items: [] } }], [{ code: "malformed_op", opIndex: 0 }]);
badOps("err-add-section-javascript-url", "add_section whose CTA carries a javascript: URL.", [{ op: "add_section", pageId: "home", afterSectionId: null, section: { id: "bad", type: "cta_banner", variant: "centered", heading: "H", cta: cta("x", { kind: "link", href: "javascript:alert(1)" }) } }], [{ code: "malformed_op", opIndex: 0 }]);
badOps("err-unknown-prop", "update_section with a property the section does not have.", [{ op: "update_section", sectionId: "hero", props: { colour: "red" } }], [{ code: "unknown_field", opIndex: 0 }]);
badOps("err-prop-of-other-type", "A property that belongs to another section type.", [{ op: "update_section", sectionId: "hero", props: { items: [] } }], [{ code: "unknown_field", opIndex: 0 }]);
badOps("err-set-theme-partial-palette", "set_theme takes a COMPLETE palette; partial palettes go through set_theme_palette.", [{ op: "set_theme", theme: { palette: { primary: "#112233" } } }], [{ code: "malformed_op", opIndex: 0 }]);
badOps("err-unknown-theme-key", "set_theme with a made-up key (zod would silently strip it).", [{ op: "set_theme", theme: { shadow: "big" } }], [{ code: "unknown_field", opIndex: 0 }]);
badOps("err-unknown-palette-key", "set_theme_palette with a made-up key.", [{ op: "set_theme_palette", palette: { border: "#000000" } }], [{ code: "unknown_field", opIndex: 0 }]);
badOps("err-unknown-meta-key", "update_meta with a made-up key.", [{ op: "update_meta", meta: { keywords: "a" } }], [{ code: "unknown_field", opIndex: 0 }]);
badOps("err-unknown-contact-key", "update_site contact with a made-up key.", [{ op: "update_site", contact: { fax: "1" } }], [{ code: "unknown_field", opIndex: 0 }]);
badOps("err-unknown-footer-key", "update_site footer with a made-up key.", [{ op: "update_site", footer: { logo: "x" } }], [{ code: "unknown_field", opIndex: 0 }]);
badOps("err-unknown-chat-key", "update_site chat with a made-up key.", [{ op: "update_site", chat: { secret: "x" } }], [{ code: "unknown_field", opIndex: 0 }]);
badOps("err-change-id", "A section's id can never change.", [{ op: "update_section", sectionId: "hero", props: { id: "new-id" } }], [{ code: "immutable_field", opIndex: 0 }]);
badOps("err-change-type", "A section's type can never change.", [{ op: "update_section", sectionId: "hero", props: { type: "faq" } }], [{ code: "immutable_field", opIndex: 0 }]);
badOps("err-update-missing-section", "update_section on an unknown id.", [{ op: "update_section", sectionId: "nope", props: { heading: "x" } }], [{ code: "section_not_found", opIndex: 0 }]);
badOps("err-remove-missing-section", "remove_section on an unknown id.", [{ op: "remove_section", sectionId: "nope" }], [{ code: "section_not_found", opIndex: 0 }]);
badOps("err-move-missing-section", "move_section on an unknown id.", [{ op: "move_section", sectionId: "nope", afterSectionId: null }], [{ code: "section_not_found", opIndex: 0 }]);
badOps("err-move-after-missing", "move_section after an id that does not exist.", [{ op: "move_section", sectionId: "faq", afterSectionId: "nope" }], [{ code: "section_not_found", opIndex: 0 }]);
badOps("err-add-after-missing", "add_section after an id not on that page.", [{ op: "add_section", pageId: "home", afterSectionId: "story", section: faqSection("extra") }], [{ code: "after_section_not_found", opIndex: 0 }]);
badOps("err-add-to-missing-page", "add_section to an unknown page id.", [{ op: "add_section", pageId: "nope", afterSectionId: null, section: faqSection("extra") }], [{ code: "page_not_found", opIndex: 0 }]);
badOps("err-remove-missing-page", "remove_page on an unknown id.", [{ op: "remove_page", pageId: "nope" }], [{ code: "page_not_found", opIndex: 0 }]);
badOps("err-invalid-merged-section", "The merged section would be invalid (heading too long).", [{ op: "update_section", sectionId: "hero", props: { heading: "x".repeat(91) } }], [{ code: "invalid_section", opIndex: 0 }]);
badOps("err-javascript-cta", "A javascript: URL in a CTA through update_section.", [{ op: "update_section", sectionId: "hero", props: { primaryCta: cta("x", { kind: "link", href: "javascript:alert(1)" }) } }], [{ code: "invalid_section", opIndex: 0 }]);
badOps("err-http-link", "Plain http link through update_section.", [{ op: "update_section", sectionId: "hero", props: { primaryCta: cta("x", { kind: "link", href: "http://example.com" }) } }], [{ code: "invalid_section", opIndex: 0 }]);
badOps("err-last-section", "A page must keep at least one section.", [{ op: "remove_section", sectionId: "story" }, { op: "remove_section", sectionId: "book" }], [{ code: "last_section", opIndex: 1 }]);
badOps("err-self-move", "A section cannot be moved after itself.", [{ op: "move_section", sectionId: "faq", afterSectionId: "faq" }], [{ code: "self_move", opIndex: 0 }]);
badOps("err-remove-home", "The home page cannot be removed.", [{ op: "remove_page", pageId: "home" }], [{ code: "home_page_protected", opIndex: 0 }]);
badOps("err-dangling-anchor", "Removing a section an anchor action points at.", [{ op: "update_section", sectionId: "hero", props: { primaryCta: cta("Jump", { kind: "anchor", sectionId: "faq" }) } }, { op: "remove_section", sectionId: "faq" }], [{ code: "dangling_anchor", opIndex: null }]);
badOps("err-duplicate-section-id", "add_section reusing an existing id (whole-site rule).", [{ op: "add_section", pageId: "about", afterSectionId: null, section: faqSection("hero") }], [{ code: "duplicate_section_id", opIndex: null, path: "pages.1.sections.0.id" }]);
badOps("err-nav-missing-page", "Replacing nav with an entry for a page that does not exist.", [{ op: "update_site", nav: [{ label: "Home", pageSlug: "" }, { label: "Blog", pageSlug: "blog" }] }], [{ code: "nav_target_missing", opIndex: null, path: "nav.1.pageSlug" }]);
badOps("err-duplicate-page-slug", "add_page with an existing slug.", [{ op: "add_page", page: { id: "about-2", slug: "about", title: "About 2", sections: [faqSection("faq-3")] } }], [{ code: "duplicate_page_slug", opIndex: null, path: "pages.2.slug" }]);
badOps("err-social-javascript", "javascript: in a social link through update_site.", [{ op: "update_site", contact: { social: [{ network: "instagram", url: "javascript:alert(1)" }] } }], [{ code: "unsafe_url", opIndex: null, path: "contact.social.0.url" }]);
badOps("err-contact-email", "Invalid email through update_site.", [{ op: "update_site", contact: { email: "nope" } }], [{ code: "invalid_email", opIndex: null, path: "contact.email" }]);
badOps("err-atomic-second-op-fails", "Op 0 is valid, op 1 fails: nothing is applied.", [{ op: "update_section", sectionId: "hero", props: { heading: "Applied?" } }, { op: "remove_section", sectionId: "nope" }], [{ code: "section_not_found", opIndex: 1 }]);

for (const c of opsCases) {
  const before = c.before ?? BASE;
  const before0 = JSON.stringify(before);
  const r = applyEditOps(before as never, c.ops);
  if (JSON.stringify(before) !== before0) throw new Error(`ops case ${c.name}: input was mutated`);
  if (c.expect.ok) {
    if (!r.ok) { problems.push(`ops case ${c.name}: expected success, got ${JSON.stringify(r.errors)}`); continue; }
    if (!c.expect.check(r.spec as unknown as J)) { problems.push(`ops case ${c.name}: hand-written check failed`); continue; }
    const sv = evaluateEditSafety(before as never, r.spec);
    const label = sv.verdict === "ok" ? "ok" : `${sv.verdict}:${sv.code}`;
    if (label !== c.expect.safety) { problems.push(`ops case ${c.name}: safety ${label}, expected ${c.expect.safety}`); continue; }
    write(`ops/${c.name}.json`, { description: c.description, before, ops: c.ops, expected: { ok: true, after: r.spec, safety: label } });
  } else {
    if (r.ok) { problems.push(`ops case ${c.name}: expected failure, got success`); continue; }
    const got = r.errors.map((e) => ({ code: e.code, opIndex: e.opIndex, ...(e.path !== undefined ? { path: e.path } : {}) }));
    const norm = (x: { code: string; opIndex: number | null; path?: string }) => `${x.code}|${x.opIndex}|${x.path ?? ""}`;
    const g = new Set(got.map(norm)), w = new Set(c.expect.errors.map(norm));
    if (g.size !== w.size || [...g].some((x) => !w.has(x))) { problems.push(`ops case ${c.name}: expected ${JSON.stringify([...w])}, engine says ${JSON.stringify([...g])}`); continue; }
    write(`ops/${c.name}.json`, { description: c.description, before, ops: c.ops, expected: { ok: false, errors: c.expect.errors } });
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

// ---------------------------------------------------------------- migration corpus
const migrateCases = [
  { name: "v0-minimal", input: "migrate/v0-minimal.json" },
  { name: "v0-adebayo-fashion", input: "migrate/v0-adebayo-fashion.json" },
];
for (const m of migrateCases) {
  const input = JSON.parse(readFileSync(path.join(ROOT, m.input), "utf8"));
  const r = migrateToLatest(input);
  if (!r.ok) throw new Error(`migration ${m.name} failed`);
  const v = validateSiteSpec(r.doc);
  if (!v.ok) throw new Error(`migration ${m.name} produced an invalid spec: ${JSON.stringify(v.errors)}`);
  write(`migrate/${m.name}.expected.json`, { from: r.from, to: r.to, spec: v.spec });
}
write("migrate/errors.json", [
  { description: "No version marker at all.", input: { slug: "x" }, expectedCode: "unsupported_schema_version" },
  { description: "schema_version from the future.", input: { schema_version: 99 }, expectedCode: "unsupported_schema_version" },
  { description: "schema_version is a string.", input: { schema_version: "1" }, expectedCode: "unsupported_schema_version" },
  { description: "schema_version zero.", input: { schema_version: 0 }, expectedCode: "unsupported_schema_version" },
  { description: "Spike marker with an unknown number.", input: { version: 2 }, expectedCode: "unsupported_schema_version" },
  { description: "Root is an array.", input: [], expectedCode: "not_an_object" },
]);

console.log(`valid ${valid.length}, invalid ${invalid.length}, ops ${opsCases.length}, migrate ${migrateCases.length}`);
const count = (d: string) => readdirSync(path.join(ROOT, d)).length;
console.log("files:", { valid: count("valid"), invalid: count("invalid"), ops: count("ops"), migrate: count("migrate") });
