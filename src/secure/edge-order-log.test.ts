// Run: npx tsx --test src/secure/edge-order-log.test.ts
// nginx error lines quote the whole request, and an order link's query is a bearer token: every form of the tracking path must be
// answered by a location that records nothing below `crit`. Reads the shipped file and picks a location as nginx does (exact, then
// the longest prefix if it is `^~`, then the first regex, then the longest prefix). The real nginx runs in deploy/edge-rehearsal.sh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const conf = readFileSync(path.join(process.cwd(), "deploy/edge/luran-sites-locations.conf"), "utf8");
const locations = [...conf.matchAll(/^location\s+(?:(=|\^~|~\*?)\s+)?(?:"([^"]+)"|(\S+))\s*\{[^\n]*\n([\s\S]*?)^\}/gm)].map((m) => ({ kind: m[1] ?? "", at: m[2] ?? m[3], body: m[4] }));

/** `uri` is the path as nginx matches it: decoded, repeated slashes merged, no query. */
function chosen(uri: string) {
  const exact = locations.find((l) => l.kind === "=" && l.at === uri);
  if (exact) return exact;
  const prefix = locations.filter((l) => (l.kind === "" || l.kind === "^~") && uri.startsWith(l.at)).sort((a, b) => b.at.length - a.at.length)[0];
  if (prefix?.kind === "^~") return prefix;
  return locations.find((l) => l.kind.startsWith("~") && new RegExp(l.at, l.kind === "~*" ? "i" : "").test(uri)) ?? prefix;
}

test("every form of the tracking path is served with its error lines dropped", () => {
  for (const uri of ["/_luran/order", "/_luran/order/", "/_luran/order/x"]) {
    const { body } = chosen(uri);
    assert.match(body, /^\s*error_log \/var\/log\/nginx\/luran-sites-order\.error\.log crit;$/m, uri);
    assert.match(body, /^\s*include \/etc\/nginx\/luran-sites-proxy\.conf;$/m, uri);
    assert.match(body, /^\s*proxy_pass http:\/\/luran_renderer;$/m, uri);
  }
});

test("every form of a sign-in path is served with its error lines dropped: the emailed link's query is a bearer token", () => {
  for (const uri of ["/_luran/sign-in", "/_luran/sign-in/", "/_luran/sign-in/confirm", "/_luran/sign-in/confirm/"]) {
    const { body } = chosen(uri);
    assert.match(body, /^\s*error_log \/var\/log\/nginx\/luran-sites-sign-in\.error\.log crit;$/m, uri);
    assert.match(body, /^\s*include \/etc\/nginx\/luran-sites-proxy\.conf;$/m, uri);
    assert.match(body, /^\s*proxy_pass http:\/\/luran_renderer;$/m, uri);
  }
  for (const uri of ["/", "/sign-in", "/_luran/sign-inx", "/_luran/account", "/_luran/checkout"]) assert.ok(!chosen(uri).body.includes("luran-sites-sign-in"), uri);
});

test("a visitor cannot send the renderer a session header", () => {
  const proxy = readFileSync(path.join(process.cwd(), "deploy/edge/luran-sites-proxy.conf"), "utf8");
  assert.match(proxy, /^proxy_set_header X-Luran-Session\s+"";$/m);
});

test("no other path is taken by it", () => {
  for (const uri of ["/", "/shop/order", "/_luran/checkout", "/_luran/checkout/return", "/_luran/orders", "/_luran/forms/order", "/api/_luran/order"]) assert.ok(!chosen(uri).body.includes("luran-sites-order"), uri);
});
