import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SiteSpec } from "../spec";
import { SiteRenderer } from "./site-renderer";

const load = (name: string) => SiteSpec.parse(JSON.parse(fs.readFileSync(`sites/${name}.json`, "utf8")));

// `footer.showPoweredBy` is still part of the SiteSpec contract, but nothing draws it any more.
for (const [name, flag] of [["mama-nkechi-kitchen", true], ["gen-lex-and-partners", false]] as const) {
  test(`no "Powered by Luran" mark is drawn on a wizard site (${name}, showPoweredBy=${flag})`, () => {
    const spec = load(name);
    assert.equal(spec.footer.showPoweredBy, flag);
    for (const preview of [false, true]) {
      const html = renderToStaticMarkup(createElement(SiteRenderer, { spec, pageSlug: "", preview, host: "x.example.test" }));
      assert.match(html, /<footer/);
      assert.ok(!/powered by/i.test(html), "the mark text is gone");
      assert.ok(!html.includes("ftr__luran") && !html.includes('href="https://luranai.com"'), "the mark link is gone");
      assert.ok(html.includes("Report this site") === !preview, "the abuse-report link is untouched");
    }
  });
}
