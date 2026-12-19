import { test } from "node:test";
import assert from "node:assert/strict";
import { widgetConfig } from "./widget-config";

test("widget config is read from runtime settings, falls back to the dev-only names, and trims blanks away", () => {
  assert.deepEqual(widgetConfig({}), { src: undefined, env: undefined, apiBase: undefined, chatAppUrl: undefined });
  assert.deepEqual(widgetConfig({ LURAN_WIDGET_ENV: "staging", LURAN_WIDGET_API_BASE: "https://staging-api.luranai.com/api/v1" }), {
    src: undefined,
    env: "staging",
    apiBase: "https://staging-api.luranai.com/api/v1",
    chatAppUrl: undefined,
  });
  assert.equal(widgetConfig({ NEXT_PUBLIC_LURAN_WIDGET_SRC: "/luran-widget.js" }).src, "/luran-widget.js");
  assert.equal(widgetConfig({ LURAN_WIDGET_SRC: "https://cdn.test/w.js", NEXT_PUBLIC_LURAN_WIDGET_SRC: "/x.js" }).src, "https://cdn.test/w.js");
  assert.equal(widgetConfig({ LURAN_WIDGET_ENV: "  ", NEXT_PUBLIC_LURAN_ENV: "production" }).env, "production");
});
