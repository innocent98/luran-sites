import { test } from "node:test";
import assert from "node:assert/strict";
import { collectionFor, DEFAULT_REPORT_URL, reportUrl } from "./forms";
import { EMPTY_BOUND } from "./bound";

const good = {
  key: "enquiry",
  title: "Send an enquiry",
  submitLabel: "Send",
  successMessage: "Thanks.",
  fields: [
    { name: "name", type: "text", label: "Your name", required: true, maxLength: 80 },
    { name: "kind", type: "select", label: "Kind", required: false, choices: ["A", "B"] },
  ],
};
const bound = (...c: unknown[]) => ({ ...EMPTY_BOUND, collections: c });

test("collectionFor returns a valid form by key and nothing for anything else", () => {
  assert.equal(collectionFor(bound(good), "enquiry")?.title, "Send an enquiry");
  assert.equal(collectionFor(bound(good), "order"), null);
  assert.equal(collectionFor(EMPTY_BOUND, "enquiry"), null);
});

test("collectionFor drops a malformed form on its own, never the others", () => {
  const bad = [
    { ...good, key: "broken", fields: [] },
    { ...good, key: "broken", fields: [{ name: "Name", type: "text", label: "x", required: true }] },
    { ...good, key: "broken", fields: [{ name: "a", type: "select", label: "x", required: true }] },
    { ...good, key: "broken", fields: [{ name: "a", type: "text", label: "x", required: true, choices: ["A"] }] },
    { ...good, key: "broken", fields: [{ name: "a", type: "text", label: "x", required: true }, { name: "a", type: "text", label: "y", required: true }] },
    { ...good, key: "broken", fields: [{ name: "a", type: "script", label: "x", required: true }] },
    { ...good, key: "broken", submitLabel: "" },
    "junk",
    null,
  ];
  for (const b of bad) assert.equal(collectionFor(bound(b, good), "broken"), null, JSON.stringify(b));
  assert.ok(collectionFor(bound(...bad, good), "enquiry"), "the good form still resolves beside broken ones");
});

test("reportUrl: default, override, and every unsafe override falls back", () => {
  assert.equal(reportUrl("glow.sites.test", undefined), `${DEFAULT_REPORT_URL}?site=glow.sites.test`);
  assert.equal(reportUrl("glow.sites.test", "https://luranai.com/report-site"), "https://luranai.com/report-site?site=glow.sites.test");
  assert.equal(reportUrl("glow.sites.test", "https://report.example.org/form"), "https://report.example.org/form?site=glow.sites.test");
  for (const bad of ["http://luranai.com/r", "javascript:alert(1)", "//evil.example/x", "https://u:p@luranai.com/r", "https://luranai.com/r?x=1", "https://luranai.com/r#frag", "not a url", "  "]) {
    assert.equal(reportUrl("glow.sites.test", bad), `${DEFAULT_REPORT_URL}?site=glow.sites.test`, bad);
  }
  // the host is data, not markup: it is encoded
  assert.ok(!reportUrl("a.test&x=1#y", undefined).includes("&x=1#"));
});
