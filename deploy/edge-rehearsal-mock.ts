/**
 * Used only by deploy/edge-rehearsal.sh: a mock of the Luran public API with the two smoke sites the real staging seed creates
 * (smoke-live, published with an `enquiry` form; smoke-suspended, suspended for abuse), listening on 0.0.0.0 so the container can reach it.
 * It also serves store-fashion, a bundle shop with a catalogue, for the secure address (checkout sells on bundle sites only).
 * Env: MOCK_RENDERER_KEY (the key to accept), SITES_DOMAIN, MOCK_API_PORT, REHEARSAL_DIR (scratch dir for the generated site files).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createMockApi } from "../src/api/mock-server";

const dir = process.env.REHEARSAL_DIR ?? "";
if (!dir) throw new Error("REHEARSAL_DIR is required");
const domain = process.env.SITES_DOMAIN ?? "staging-sites.luranai.com";
const port = Number(process.env.MOCK_API_PORT ?? 4010);
const sitesDir = path.join(dir, "sites");
const boundDir = path.join(dir, "bound");
mkdirSync(sitesDir, { recursive: true });
mkdirSync(boundDir, { recursive: true });

const base = JSON.parse(readFileSync("sites/glow-salon.json", "utf8"));
for (const slug of ["smoke-live", "smoke-suspended"]) {
  const spec = { ...base, slug, meta: { ...base.meta, name: "Luran staging smoke" } };
  writeFileSync(path.join(sitesDir, `${slug}.json`), JSON.stringify(spec));
}
const bound = JSON.parse(readFileSync("fixtures/bound/glow-salon.json", "utf8"));
bound.collections = [
  {
    key: "enquiry",
    title: "Send an enquiry",
    submitLabel: "Send",
    successMessage: "Thanks, we will reply soon.",
    fields: [
      { name: "name", type: "text", label: "Your name", required: true, maxLength: 80 },
      { name: "email", type: "email", label: "Email", required: false },
      { name: "phone", type: "phone", label: "Phone or WhatsApp", required: false },
      { name: "message", type: "textarea", label: "Your message", required: true },
    ],
  },
];
writeFileSync(path.join(boundDir, "smoke-live.json"), JSON.stringify(bound));

// No spec file for this slug: the mock serves it from fixtures/bundles/valid, with this catalogue.
writeFileSync(path.join(boundDir, "store-fashion.json"), readFileSync("fixtures/bound/store-fashion.json"));

const api = createMockApi({ port, host: "0.0.0.0", sitesDir, boundDir, domain, partsHash: "0123456789ab" });
api.listen().then(async (p) => {
  await fetch(`http://127.0.0.1:${p}/__mock/state`, { method: "POST", body: JSON.stringify({ slug: "smoke-suspended", state: "suspended_abuse" }) });
  // Buyer sign-in, optional, set before the renderer first asks (it keeps a shop's setting for a moment).
  await fetch(`http://127.0.0.1:${p}/__mock/sign-in`, { method: "POST", body: JSON.stringify({ slug: "store-fashion", enabled: true }) });
  console.log(`rehearsal mock API on :${p} for *.${domain}`);
});
