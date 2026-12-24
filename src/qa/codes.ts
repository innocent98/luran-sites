/**
 * Stable finding codes. A code is a public contract with the dashboard and the backend (they key
 * copy and icons off it): never rename or reuse one, add a new one. `ownerHint` is what the owner reads.
 * Severity here is the DEFAULT; analyze.ts may raise or lower it from the measured numbers.
 */
import type { Severity } from "./types";

export type CodeInfo = { severity: Severity; title: string; ownerHint: string };

export const CODES = {
  QA_PAGE_LOAD_FAILED: { severity: "error", title: "Page did not load", ownerHint: "A page of your site returned an error or timed out." },
  QA_OVERFLOW_X: { severity: "error", title: "Sideways scrolling on mobile", ownerHint: "Something is wider than the screen, so visitors can scroll sideways." },
  QA_EDGE_GUTTER: { severity: "warning", title: "Site does not reach the screen edges", ownerHint: "A strip of blank space shows down the side of the page." },
  QA_TEXT_OFFSCREEN: { severity: "error", title: "Text runs off the screen", ownerHint: "A word or line is too long for the screen and gets cut off." },
  QA_TEXT_CLIPPED: { severity: "warning", title: "Text is cut off", ownerHint: "Part of some text is hidden by its container." },
  QA_TEXT_OVERLAP: { severity: "warning", title: "Text overlaps other text", ownerHint: "Two pieces of text sit on top of each other." },
  QA_CONTRAST_LOW: { severity: "error", title: "Text is hard to read", ownerHint: "The text colour is too close to the background colour." },
  QA_CONTRAST_AA: { severity: "warning", title: "Text contrast below the accessibility guideline", ownerHint: "Some text is a little faint against its background." },
  QA_CONTRAST_UNVERIFIABLE: { severity: "info", title: "Contrast could not be verified", ownerHint: "Text over a photo or gradient could not be measured automatically." },
  QA_TAP_TARGET_TINY: { severity: "error", title: "Button or link far too small to tap", ownerHint: "Some buttons or links are too small to hit with a finger." },
  QA_TAP_TARGET_SMALL: { severity: "warning", title: "Button or link small to tap", ownerHint: "Some buttons or links are smaller than the recommended 44px." },
  QA_IMG_ALT_MISSING: { severity: "error", title: "Image without a description", ownerHint: "An image has no alt text, so screen readers cannot describe it." },
  QA_IMG_ALT_WEAK: { severity: "warning", title: "Image description is not useful", ownerHint: "An image's alt text is a file name or a placeholder word." },
  QA_IMG_BROKEN: { severity: "error", title: "Image does not load", ownerHint: "An image failed to load and shows as a broken picture." },
  QA_IMG_OVERSIZED: { severity: "warning", title: "Image is much larger than needed", ownerHint: "A very large image slows the site down on phones." },
  QA_IMG_HUGE: { severity: "error", title: "Image is far too heavy", ownerHint: "An image is so large it will make the site very slow on mobile data." },
  QA_LINK_BROKEN: { severity: "error", title: "Link leads nowhere", ownerHint: "A link on your site points to a page that does not exist." },
  QA_LINK_ANCHOR_MISSING: { severity: "error", title: "Link jumps to a section that does not exist", ownerHint: "A button scrolls to a section that is not on the page." },
  QA_LINK_EMPTY: { severity: "warning", title: "Link goes nowhere", ownerHint: "A link or button has no destination." },
  QA_LINK_MALFORMED: { severity: "error", title: "Phone, email or WhatsApp link is malformed", ownerHint: "A contact link is not written correctly, so it will not open." },
  QA_LINK_EXTERNAL_UNREACHABLE: { severity: "warning", title: "External link could not be reached", ownerHint: "A link to another website did not answer." },
  QA_CONSOLE_ERROR: { severity: "warning", title: "Browser console error", ownerHint: "The page logged an error while loading." },
  QA_UNFILLED_IMAGE_SLOT: { severity: "warning", title: "Picture placeholder still showing", ownerHint: "A picture spot on your site has no photo yet, so a grey placeholder shows. Add a photo or remove the spot." },
  QA_CSP_VIOLATION: { severity: "error", title: "Page tried to load something it is not allowed to", ownerHint: "Something on the page (a script, style or picture from another website) was blocked for your visitors' safety, so part of the page will not work." },
  QA_PAGE_ERROR: { severity: "error", title: "Script crashed", ownerHint: "A script on the page crashed." },
  QA_REQUEST_FAILED: { severity: "warning", title: "Part of the page failed to load", ownerHint: "A file the page asked for could not be loaded." },
  QA_CLS_HIGH: { severity: "warning", title: "Page jumps around while loading", ownerHint: "Content shifts while the page loads, which is annoying on a phone." },
  QA_MOBILE_NAV_MISSING: { severity: "error", title: "No mobile menu", ownerHint: "On a phone the header shows a whole row of links with no menu button, so it crowds the screen. Use a menu button that opens the links." },
  QA_SECTIONS_FEW: { severity: "warning", title: "Home page is thin", ownerHint: "The home page has only a few sections. A fuller page (what you offer, why people trust you, questions, a call to action) converts better." },
  QA_MOTION_IGNORES_REDUCED: { severity: "warning", title: "Animations ignore the reduced-motion setting", ownerHint: "Some animations keep moving for visitors who asked their phone for less motion. They should stand still." },
  QA_MOTION_HIDES_CONTENT: { severity: "warning", title: "Content stays invisible", ownerHint: "Some text or pictures never appear because an entrance animation hides them. Visitors who prefer less motion, or whose browser blocks scripts, see an empty gap." },
  QA_PERF_TRANSFER: { severity: "warning", title: "Page is heavy on mobile data", ownerHint: "The page downloads more data than a mobile budget allows." },
  QA_PERF_REQUESTS: { severity: "warning", title: "Too many requests", ownerHint: "The page makes more requests than the budget allows." },
  QA_PERF_LCP: { severity: "warning", title: "Main content appears slowly", ownerHint: "The biggest element on the page takes too long to show." },
  QA_PERF_DOM: { severity: "info", title: "Very large page structure", ownerHint: "The page has an unusually large number of elements." },
} as const satisfies Record<string, CodeInfo>;

export type QaCode = keyof typeof CODES;

/** axe rules we deliberately skip because a native check owns them (avoids double-reporting). */
export const AXE_SKIP_RULES = ["color-contrast", "image-alt", "target-size"];

export function axeCode(ruleId: string): string {
  return "QA_A11Y_" + ruleId.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}
