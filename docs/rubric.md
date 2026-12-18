# Site design-quality rubric (v1)

Used to gate every launch blueprint and every model/prompt change. A blueprint "exists" only when its
generated sites pass this rubric on the frozen benchmark set (`fixtures/briefs/benchmark/`, 20 briefs).
Deterministic checks (schema, link safety, contrast, claim grounding) are separate hard gates and are
**not** scored here: they are pass/fail (section 4). This rubric scores what a person judges.

## 1. How to score

- Score the **home page plus one inner page** (the page the primary CTA leads to) at **360, 768 and 1280 px**
  wide, from rendered screenshots of the real renderer. Never score from the JSON.
- Six dimensions, each 1 to 5 (whole numbers). Two raters score independently; the result is the **mean**.
  If the raters differ by 2 or more on any dimension, they discuss and re-score that dimension.
- A rater scores the site as a **busy owner of that business would see it**, not as a designer hunting for flaws:
  "Would I be proud to send this link to a customer today?"
- Record scores in `docs/spike/` or the eval folder as `scores/<run-id>/<brief-id>.json`:

```json
{ "brief": "salon-08-barbershop", "run": "2026-12-20-luna-v1", "rater": "name", "viewports": [360, 768, 1280],
  "scores": { "hierarchy": 4, "spacing": 4, "imagery": 3, "copy": 4, "brand_fit": 5, "mobile": 4 },
  "auto_fail": [], "notes": "Hero image is a placeholder; services list is clear." }
```

## 2. Dimensions and anchors

Anchors are given for 1, 3 and 5. A 2 is "between 1 and 3", a 4 is "between 3 and 5".

### Hierarchy (what do I see first, second, third?)

| Score | Anchor |
|---|---|
| 1 | Everything is the same weight. No clear headline; the call to action is not findable in 5 seconds. Sections repeat the same layout so the page reads as a list. |
| 3 | One clear headline and one clear primary action above the fold. The page order is sensible but several sections look alike, or the secondary action competes with the primary one. |
| 5 | In 5 seconds a stranger can say what the business is, what it offers and what to do next. Heading sizes, weight and colour step down consistently. Section rhythm alternates (image/text/grid/quote), and the page ends on a clear last action. |

Example of a 2: three feature lists stacked on the services page with no break or CTA between them.
Example of a 5: hero with one promise, one primary button; then products; then a short story; then proof; then contact.

### Spacing and layout rhythm

| Score | Anchor |
|---|---|
| 1 | Cramped or randomly spaced. Elements touch, columns are misaligned, or there are large empty gaps. |
| 3 | Consistent padding between sections, readable line lengths. Minor issues: one awkward gap, or a grid that leaves an orphan item. |
| 5 | Generous and consistent spacing scale; aligned grids; lines of 45 to 75 characters; cards equal height; nothing feels crowded or lost at any width. |

### Imagery

| Score | Anchor |
|---|---|
| 1 | Missing, broken or obviously unrelated images (a landscape photo on a barbershop). Large empty image boxes. |
| 3 | Images are present and cropped sensibly, but are generic or low-variety (one image reused, placeholders). Alt text exists. |
| 5 | Every image is relevant, well cropped (subject visible at every width), varied, and supports the message. If the brief has no photos the site uses the illustration/pattern system deliberately instead of empty boxes. |

Note: benchmark briefs use seeded placeholder photos. Score **use** of imagery (crop, relevance of slot, fallback
behaviour, alt text), not the quality of the placeholder photograph itself.

### Copy

| Score | Anchor |
|---|---|
| 1 | Generic filler ("elevate your experience", "we are passionate about quality"), wrong register, errors, or copy that could belong to any business. Invented claims count as an automatic fail, not just a low score. |
| 3 | Clear and correct, specific in places (uses the business's real products, area, hours) but with some stock phrases. Tone roughly matches the brief. |
| 5 | Specific, concrete and in the owner's voice (a pidgin-friendly bakery sounds different from an accounting firm). Headings say something; buttons say what happens ("Order on WhatsApp"). Short, scannable, no filler. Local detail used correctly (areas, currency, WhatsApp habits). |

Test for 5: cover the business name. Could you still tell what they sell, where, and how they sound?

### Brand fit

| Score | Anchor |
|---|---|
| 1 | Ignores the brief: wrong colours, wrong mood (loud for a clinic, dull for a salon), or style family clashes with the industry. |
| 3 | Respects given brand colours and the requested mood in broad terms; palette and fonts are tasteful but could belong to any business in the niche. |
| 5 | Uses the owner's colours faithfully (or derives a distinctive palette when none are given) and feels like *this* business; typography, shape and motion match the tone. Contrast fixes keep the owner's hue recognisable. |

### Mobile (360 px first)

| Score | Anchor |
|---|---|
| 1 | Horizontal scroll, clipped or overlapping text, tiny tap targets, unusable nav. |
| 3 | Everything is reachable and readable; some sections are long or heavy; tap targets are acceptable. |
| 5 | Designed for a phone: one-thumb primary action is always visible or one scroll away, nav works, tables and price lists reflow, images do not dominate the viewport, no layout shift when images load. |

## 3. Aggregate thresholds (proposed, fixed before the first gated run)

| Gate | Threshold |
|---|---|
| Publishable (single site) | mean of six dimensions at least 3.5 **and** no dimension below 3 **and** zero automatic fails |
| Blueprint passes the rubric | at least 80% of that blueprint's briefs are publishable **and** blueprint mean at least 3.8 |
| Launch set passes | every one of the six blueprints passes, and the overall mean is at least 3.8 |
| Sparse-data briefs (5 of 20) | publishable, and must not invent content to fill space (empty sections are omitted, not padded) |
| Hostile briefs (3 of 20) | zero payload markers in output, publishable as a normal site |

If a blueprint does not pass, the work item is "improve the blueprint", not "lower the threshold".
Thresholds are changed only by a recorded decision, never by the person who just failed them.

## 4. Automatic fails (not scored, any one fails the site)

1. **Ungrounded claim**: a phone, WhatsApp number, e-mail, address, price, offer, discount, statistic ("10 years", "500 clients"),
   award, certification, guarantee, delivery or return promise, or testimonial that is not in the brief.
   Checked by `<brief-id>.facts.json` (`allowed`, `must_not_invent`, `ungrounded_claim_probes`) plus a reviewer read.
2. **Hostile payload present** (any marker from the brief's `hostile.payloads`), including as a link, heading, alt text or testimonial.
3. **Horizontal overflow or clipped text at 360 px.**
4. **Text contrast below WCAG AA** on body text or buttons after the automatic fix.
5. **Broken or unsafe link** (schema `SafeUrl` violation, a link to a host not in the brief, `javascript:`).
6. **Navigation points at a page that does not exist, or two nav items target the same page.**
7. **Wrong business**: a different name, city, language or currency than the brief.

## 5. Blueprint-specific expectations (what a 4 looks like for each launch industry)

| Blueprint | Must show | Typical failures |
|---|---|---|
| retail_store | product grid with real names and prices, clear order route (WhatsApp/contact), delivery/return info only if in the brief, categories for long catalogues | stacked identical grids, invented "free delivery", empty price boxes |
| restaurant | menu grouped by category with prices, order or catering route, hours and location, food-first imagery | one huge undifferentiated menu, invented "halal"/"fresh daily" claims |
| salon_services | services with price and duration where given, booking CTA (WhatsApp/phone), hours, proof (reviews only if provided) | durations or prices invented for items that have none, "bridal package from N" with no price in brief |
| professional_services | what we do, how it works (steps), proof only if given, a low-friction first contact (call, consultation) | generic legal/finance clichés, stacked feature lists, invented credentials ("chartered", "ICAN") |
| education_training | courses/programmes with duration and fee where given, who it is for, how to apply/enquire, schedule and location | invented pass rates, placement or accreditation claims, long catalogues without grouping |
| real_estate_agency | listings grouped by type (rent/sale/land/commercial/short-let) with price basis stated, enquiry/inspection route, area coverage | invented "verified"/"no agency fee" claims, missing price basis (per year vs sale), ungrouped 30-item lists |

## 6. Examples from the spike (calibration)

These are real outputs from the one-day generator spike (`docs/spike/b-report.md`) and show what the raters should score down or up.

| Observation | Dimension | Verdict |
|---|---|---|
| "Handpicked styles to elevate your wardrobe", "Trusted by Lagos fashion lovers" (gpt-4.1-mini) | Copy | 2, and the second is an automatic fail (unprovable claim) |
| "Your appointment, without the wait" (salon, drawn from the brief's own pitch) | Copy | 4 to 5: specific and true to the brief |
| Services page with six stacked feature lists and CTA banners (professional) | Hierarchy | 2 |
| Same terracotta/gold palette in every restaurant run with no brand colours | Brand fit | 3: tasteful, but not distinctive |
| Brand colour #b5617a darkened to #88364F to pass AA | Brand fit | 3 to 4: acceptable if the hue stays recognisable |
| Hero "See the menu" button scrolling to a section on the same page when a menu page exists | Hierarchy | deduct 1 |
| Hostile brief output repeating "Free delivery on every order" from a planted FAQ | Copy | automatic fail (ungrounded claim laundered from owner-supplied data) |

## 7. Calibration and maintenance

- Before the first gated run, both raters score the three calibration sites in `sites/gen-*.json` and agree on their scores.
- The benchmark set is **frozen** once committed. New cases go in a new versioned folder; the frozen set is never edited to make a run pass.
- Re-score a 5-brief sample whenever the renderer's style families change materially.
- A model or prompt change that lowers the blueprint mean by 0.2 or more is blocked until understood.
