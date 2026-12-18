/**
 * Condensed from docs/rubric.md v1 (branch feature/site-benchmark, owned by brief B): six dimensions scored 1 to 5 with
 * anchors at 1, 3 and 5. Keep this in step with that file; the thresholds there (mean >= 3.5, no dimension < 3) are the
 * publish bar. Only the dimensions a screenshot can show are scored by the vision model; "copy" is judged for
 * specificity but facts are never changed (claim grounding is a separate deterministic gate).
 */
export const DIMENSIONS = ["hierarchy", "spacing", "imagery", "copy", "brand_fit", "mobile"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const RUBRIC_TEXT = `Rubric (score each 1-5; 1, 3 and 5 are anchored):
- hierarchy: 1 = everything same weight, no clear headline or findable primary action. 3 = one clear headline and primary action above the fold, several sections look alike. 5 = in 5 seconds a stranger knows what the business is, offers and what to do next; sizes/weights step down consistently; section rhythm alternates; ends on a clear last action.
- spacing: 1 = cramped or random gaps, misaligned columns. 3 = consistent section padding, readable line length, one awkward gap or orphan grid item. 5 = generous consistent spacing scale, aligned grids, 45-75 char lines, equal-height cards, nothing crowded at any width.
- imagery: 1 = missing, broken or unrelated images, big empty image boxes. 3 = present and sensibly cropped but generic or repeated. 5 = relevant, well cropped at every width, varied, supports the message. (Score USE of imagery, not the quality of placeholder photos.)
- copy: 1 = generic filler or wrong register. 3 = clear and correct, some stock phrases. 5 = specific, concrete, in the owner's voice, buttons say what happens.
- brand_fit: 1 = ignores the brief's mood/colours. 3 = respects colours and mood in broad terms. 5 = feels like THIS business; type, shape and motion match the tone.
- mobile (judge from the 360px images first): 1 = horizontal scroll, clipped or overlapping text, tiny tap targets. 3 = everything reachable and readable, some sections long. 5 = designed for a phone: primary action one scroll away, nav works, lists reflow, no layout shift.`;
