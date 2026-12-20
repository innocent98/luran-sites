// JSON Schema export of the bundle contract (draft-07). Kept apart from the generator script so tests can import it
// without running the generator.
import { z } from "zod";
import { BUNDLE_LIMITS, BundleSchema, HTML_FORBIDDEN_TAG_PATTERN } from "./schema";

const CROSS_RULES_NOTE =
  "STRUCTURE PLUS A SOUND SUBSET OF THE LIMITS. JSON Schema cannot express: (1) duplicate_section_id (ids unique across layout.header, layout.footer and every page section, " +
  "reported on the later occurrence), duplicate_page_path, duplicate_slot (assets[].slot unique), first_page_not_home (pages[0].path must be \"/\"); " +
  "(2) html_forbidden_tag: section html matching the regex HTML_FORBIDDEN_TAG_PATTERN below (search, NO ignore-case flag; <html <head <body <script <style, open or close, followed by a non-name character); " +
  "(3) byte limits: section html <= 40 KB, css <= 150 KB, js <= 100 KB, total compact JSON of the parsed bundle <= 600 KB (UTF-8 bytes, KB = 1024; the maxLength values here count code points, so they only reject what is certainly too big); " +
  "(4) text limits count Unicode code points (len() in Python). Cross rules run only when the structure is valid. Verify with fixtures/bundles/invalid.";

export function buildBundleJsonSchema() {
  const js = z.toJSONSchema(BundleSchema, { target: "draft-7", unrepresentable: "any", io: "input" }) as Record<string, unknown>;
  js.title = "Bundle";
  js.$comment = CROSS_RULES_NOTE;
  js["x-bundle-version"] = 1;
  js["x-html-forbidden-tag-pattern"] = HTML_FORBIDDEN_TAG_PATTERN;
  js["x-limits"] = BUNDLE_LIMITS;
  return js;
}

