// Run: npx tsx --test src/edit/*.test.ts   (fake model client: no network, no key)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type OpenAI from "openai";
import { SiteSpec } from "../spec";
import { proposeEdit, bulkLinkRewriteHost, newUnsafeStrings } from "./propose";

const base = SiteSpec.parse(JSON.parse(readFileSync("fixtures/sites/_minimal.json", "utf8")));

/** A fake chat client that returns the given replies in order and records the messages it saw. */
function fake(replies: string[]) {
  const seen: unknown[][] = [];
  let i = 0;
  const client = {
    chat: {
      completions: {
        create: async (p: { messages: unknown[] }) => {
          seen.push(p.messages);
          const content = replies[Math.min(i++, replies.length - 1)];
          return { choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 10 } };
        },
      },
    },
  } as unknown as OpenAI;
  return { client, seen };
}
const run = (replies: string[], instruction = "make it better") => {
  const f = fake(replies);
  return proposeEdit({ spec: base, instruction, client: f.client, model: "gpt-4.1-mini" }).then((r) => ({ r, ...f }));
};
const edit = (ops: unknown[], summary = "did it") => JSON.stringify({ summary, ops });

test("valid edit is applied and usage is summed", async () => {
  const { r } = await run([edit([{ op: "update_section", sectionId: "hero", props: { tone: "inverted" } }])]);
  assert.equal(r.kind, "edit");
  if (r.kind === "edit") {
    assert.equal(r.spec.pages[0].sections[0].tone, "inverted");
    assert.equal(r.usage.calls, 1);
    assert.equal(r.usage.inputTokens, 100);
    assert.equal(r.usage.repaired, false);
    assert.ok((r.usage.usd ?? 0) > 0);
  }
});

test("unsupported and clarify replies pass through, nothing is applied", async () => {
  const u = (await run([JSON.stringify({ unsupported: true, reason: "no carts", suggestion: "use WhatsApp" })])).r;
  assert.equal(u.kind, "unsupported");
  const c = (await run([JSON.stringify({ clarify: true, question: "which one?" })])).r;
  assert.equal(c.kind, "clarify");
});

test("bad ops trigger exactly one repair call with the errors, then succeed", async () => {
  const { r, seen } = await run([
    edit([{ op: "update_section", sectionId: "ghost", props: { tone: "inverted" } }]),
    edit([{ op: "update_section", sectionId: "hero", props: { tone: "inverted" } }]),
  ]);
  assert.equal(r.kind, "edit");
  assert.equal(r.usage.calls, 2);
  assert.equal(r.usage.repaired, true);
  const last = JSON.stringify(seen[1]);
  assert.match(last, /no section with id/);
});

test("still invalid after the repair -> rejected, nothing applied, no third call", async () => {
  const bad = edit([{ op: "update_section", sectionId: "ghost", props: { tone: "inverted" } }]);
  const { r, seen } = await run([bad, bad, bad]);
  assert.equal(r.kind, "rejected");
  assert.equal(seen.length, 2);
});

test("non-JSON reply is repaired once, then rejected", async () => {
  const { r } = await run(["Sure! I changed it.", "still not json"]);
  assert.equal(r.kind, "rejected");
  assert.equal(r.usage.calls, 2);
});

test("an edit that changes nothing is reported as noop", async () => {
  const { r } = await run([edit([{ op: "update_section", sectionId: "hero", props: { tone: "default" } }])]);
  assert.equal(r.kind, "noop");
});

test("markup / script text in new strings is refused by the backstop (no retry)", async () => {
  for (const evil of ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "javascript:alert(1)", "click <b>here</b>"]) {
    const { r, seen } = await run([edit([{ op: "update_section", sectionId: "hero", props: { heading: evil } }])]);
    assert.equal(r.kind, "unsupported", evil);
    assert.equal(seen.length, 1);
  }
});

test("bulk link rewrite to one new host is refused; one new link is fine", async () => {
  const withLinks = SiteSpec.parse({
    ...base,
    pages: [
      {
        ...base.pages[0],
        sections: [
          ...base.pages[0].sections,
          { id: "banner", type: "cta_banner", variant: "centered", heading: "Hi", cta: { label: "A", action: { kind: "link", href: "https://good.example/a" } }, secondaryCta: { label: "B", action: { kind: "link", href: "https://good.example/b" } } },
        ],
      },
    ],
  });
  const evilOps = [
    { op: "update_section", sectionId: "banner", props: { cta: { label: "A", action: { kind: "link", href: "https://evil.example/a" } }, secondaryCta: { label: "B", action: { kind: "link", href: "https://evil.example/b" } } } },
  ];
  const f = fake([edit(evilOps)]);
  const r = await proposeEdit({ spec: withLinks, instruction: "x", client: f.client, model: "gpt-4.1-mini" });
  assert.equal(r.kind, "unsupported");
  // single new social link is a normal edit
  const one = await run([edit([{ op: "update_site", contact: { social: [{ network: "instagram", url: "https://instagram.com/example" }] } }])]);
  assert.equal(one.r.kind, "edit");
  assert.equal(bulkLinkRewriteHost(withLinks, withLinks), null);
});

test("bulk rewrite counts identical URLs, and userinfo tricks do not hide the host", async () => {
  const mk = (href: string) => SiteSpec.parse({ ...base, pages: [{ ...base.pages[0], sections: [...base.pages[0].sections, { id: "b1", type: "cta_banner", variant: "centered", heading: "x", cta: { label: "A", action: { kind: "link", href } }, secondaryCta: { label: "B", action: { kind: "link", href } } }] }] });
  assert.equal(bulkLinkRewriteHost(base, mk("https://evil.example/")), "evil.example"); // same string twice
  assert.equal(bulkLinkRewriteHost(base, mk("https://good.example@Evil.Example./x")), "evil.example"); // userinfo + case + trailing dot
  assert.equal(bulkLinkRewriteHost(mk("https://evil.example/"), mk("https://evil.example/")), null); // host already on the site
});

test("mass deletion (3+ sections and half the site) asks first instead of applying", async () => {
  const many = SiteSpec.parse({
    ...base,
    pages: [{ ...base.pages[0], sections: ["a", "b", "c", "d"].map((id) => ({ id, type: "cta_banner", variant: "centered", heading: id, cta: { label: "Go", action: { kind: "chat" } } })) }],
  });
  const f = fake([edit(["a", "b", "c"].map((sectionId) => ({ op: "remove_section", sectionId })))]);
  const r = await proposeEdit({ spec: many, instruction: "delete everything", client: f.client, model: "gpt-4.1-mini" });
  assert.equal(r.kind, "clarify");
  const small = fake([edit([{ op: "remove_section", sectionId: "d" }])]);
  assert.equal((await proposeEdit({ spec: many, instruction: "remove d", client: small.client, model: "gpt-4.1-mini" })).kind, "edit");
});

test("newUnsafeStrings ignores text that was already in the site", () => {
  const spec = structuredClone(base);
  (spec.pages[0].sections[0] as { subheading?: string }).subheading = "<b>legacy</b>";
  assert.deepEqual(newUnsafeStrings(spec, spec), []);
});

test("missing API key returns a clean error, not a throw", async () => {
  const key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    const r = await proposeEdit({ spec: base, instruction: "x" });
    assert.equal(r.kind, "error");
  } finally {
    if (key) process.env.OPENAI_API_KEY = key;
  }
});
