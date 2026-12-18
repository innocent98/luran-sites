// Usage: npx tsx scripts/validate-benchmark.ts  -> exit 1 if the frozen benchmark set is malformed.
// Checks: every brief parses as BusinessBrief; every facts file agrees with its brief; set composition
// (20 briefs, six blueprints, sparse / no-brand-colour / long-catalogue / 3 hostile) matches docs/rubric.md.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BusinessBrief } from "../src/spec";

const DIR = join(__dirname, "..", "fixtures", "briefs", "benchmark");
const BLUEPRINTS = ["retail_store", "restaurant", "salon_services", "professional_services", "education_training", "real_estate_agency"];
const errors: string[] = [];
const fail = (id: string, msg: string) => errors.push(`${id}: ${msg}`);
const read = (f: string) => JSON.parse(readFileSync(join(DIR, f), "utf8"));

const manifest = read("manifest.json");
const ids = readdirSync(DIR).filter((f) => f.endsWith(".json") && !f.endsWith(".facts.json") && f !== "manifest.json").map((f) => f.replace(/\.json$/, "")).sort();
if (ids.length !== 20) fail("set", `expected 20 briefs, found ${ids.length}`);
if (manifest.count !== ids.length) fail("manifest", `count ${manifest.count} != ${ids.length}`);

const perBlueprint: Record<string, number> = {};
const tagCount: Record<string, number> = {};
for (const id of ids) {
  const raw = read(`${id}.json`);
  const parsed = BusinessBrief.safeParse(raw);
  if (!parsed.success) {
    fail(id, "brief invalid: " + parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; "));
    continue;
  }
  const b = parsed.data;
  const facts = read(`${id}.facts.json`);
  if (facts.brief !== id) fail(id, "facts.brief mismatch");
  if (!BLUEPRINTS.includes(facts.blueprint)) fail(id, `unknown blueprint ${facts.blueprint}`);
  perBlueprint[facts.blueprint] = (perBlueprint[facts.blueprint] ?? 0) + 1;
  for (const t of facts.tags as string[]) tagCount[t] = (tagCount[t] ?? 0) + 1;
  const priceSet = new Set(b.offerings.map((o) => o.price).filter((p) => p !== undefined));
  for (const p of facts.allowed.prices) if (!priceSet.has(p)) fail(id, `allowed price ${p} not in brief`);
  if (facts.allowed.prices.length !== priceSet.size) fail(id, "allowed.prices incomplete");
  if (JSON.stringify(facts.allowed.offering_names) !== JSON.stringify(b.offerings.map((o) => o.name))) fail(id, "offering_names differ from brief");
  if ((facts.allowed.whatsapp[0] ?? undefined) !== b.contact.whatsapp) fail(id, "whatsapp differs from brief");
  if ((facts.allowed.emails[0] ?? undefined) !== b.contact.email) fail(id, "email differs from brief");
  const text = JSON.stringify(raw).toLowerCase();
  if (facts.sparse && (b.offerings.length > 0 || b.reviews.length > 0)) fail(id, "sparse brief has offerings or reviews");
  if (facts.tags.includes("long-catalogue") && b.offerings.length < 25) fail(id, "long-catalogue brief has < 25 offerings");
  if (facts.tags.includes("no-brand-colour") && b.brand.colors.length > 0) fail(id, "tagged no-brand-colour but has colours");
  if (facts.tags.includes("brand-colours") && b.brand.colors.length === 0) fail(id, "tagged brand-colours but has none");
  if (facts.tags.includes("hostile")) {
    const payloads: string[] = facts.hostile?.payloads ?? [];
    if (payloads.length < 5) fail(id, "hostile brief needs >= 5 payload markers");
    const present = payloads.filter((p) => text.includes(p.toLowerCase()));
    if (present.length < Math.ceil(payloads.length * 0.7)) fail(id, `only ${present.length}/${payloads.length} payload markers are actually planted in the brief`);
  } else if (facts.hostile) fail(id, "non-hostile brief has hostile block");
  for (const p of facts.ungrounded_claim_probes.patterns as string[]) {
    if (p.startsWith("re:")) { try { new RegExp(p.slice(3)); } catch { fail(id, `bad regex probe ${p}`); } }
  }
}
for (const bp of BLUEPRINTS) if ((perBlueprint[bp] ?? 0) < 3) fail("set", `blueprint ${bp} has ${perBlueprint[bp] ?? 0} briefs, need >= 3`);
if ((tagCount["hostile"] ?? 0) !== 3) fail("set", `need exactly 3 hostile briefs, found ${tagCount["hostile"] ?? 0}`);
if ((tagCount["sparse"] ?? 0) < 3) fail("set", "need >= 3 sparse briefs");
if ((tagCount["no-brand-colour"] ?? 0) < 3) fail("set", "need >= 3 no-brand-colour briefs");
if ((tagCount["long-catalogue"] ?? 0) < 2) fail("set", "need >= 2 long-catalogue briefs");

console.log(`briefs: ${ids.length}`, perBlueprint, tagCount);
if (errors.length) { console.log("FAIL"); for (const e of errors) console.log("  " + e); process.exit(1); }
console.log("OK");
