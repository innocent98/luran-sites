import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Page } from "playwright-core";
import { NetPolicy, type publicOnlyLookup } from "./net-policy";
import { installImageCache } from "./runner";

// The vulnerable path: a cross-origin image whose host answers 302 -> an internal service. Playwright's route.fetch()
// follows that redirect inside Node, after the policy had only looked at the first URL.
let secret: http.Server;
let redirector: http.Server;
let secretHits = 0;
let redirectOrigin = "";
let secretOrigin = "";

const loopbackLookup = ((_h: string, o: unknown, cb: (...x: unknown[]) => void) => {
  const done = typeof o === "function" ? (o as (...x: unknown[]) => void) : cb;
  return typeof o === "object" && o !== null && (o as { all?: boolean }).all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4);
}) as unknown as typeof publicOnlyLookup;

before(async () => {
  secret = http.createServer((_req, res) => {
    secretHits++;
    res.writeHead(200, { "content-type": "image/png" });
    res.end("INTERNAL-SECRET");
  });
  await new Promise<void>((r) => secret.listen(0, "127.0.0.1", r));
  secretOrigin = `http://127.0.0.1:${(secret.address() as AddressInfo).port}`;
  redirector = http.createServer((_req, res) => {
    res.writeHead(302, { location: `${secretOrigin}/latest/meta-data` });
    res.end();
  });
  await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", r));
  redirectOrigin = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`;
});
after(() => {
  secret.close();
  redirector.close();
});

/** A stand-in for the Playwright route whose `fetch` behaves like the real one: it follows redirects by itself. */
function fakeRoute(url: string) {
  const calls = { fulfill: [] as { body?: Buffer | string }[], abort: 0, fallback: 0, fetch: 0 };
  const route = {
    request: () => ({ url: () => url, resourceType: () => "image", headers: () => ({}), method: () => "GET" }),
    fetch: async () => {
      calls.fetch++;
      const r = await fetch(url); // follows the 302
      const buf = Buffer.from(await r.arrayBuffer());
      return { status: () => r.status, headers: () => ({ "content-type": "image/png" }), body: async () => buf };
    },
    fulfill: async (o: { body?: Buffer | string }) => void calls.fulfill.push(o),
    abort: async () => void calls.abort++,
    fallback: async () => void calls.fallback++,
  };
  return { route, calls };
}

test("a cross-origin image that redirects to an internal address is never fetched and never reaches the page", async () => {
  let handler: ((r: unknown) => Promise<void>) | undefined;
  const page = { route: async (_m: unknown, h: (r: unknown) => Promise<void>) => void (handler = h) } as unknown as Page;
  // the redirecting host is allowed (it stands in for a public host); the internal service is not
  const policy = new NetPolicy(["http://tested.localhost:3110", redirectOrigin]);
  await installImageCache(page, "http://tested.localhost:3110", mkdtempSync(path.join(tmpdir(), "qa-egress-")), policy, { lookup: loopbackLookup });
  secretHits = 0;
  const { route, calls } = fakeRoute(`${redirectOrigin}/logo.png`);
  await handler!(route);
  assert.equal(secretHits, 0, "the internal server must receive no request");
  assert.equal(calls.fetch, 0, "route.fetch (which follows redirects in Node) must not be used");
  assert.equal(calls.fulfill.length, 0, "no internal content may be handed to the page");
  assert.equal(calls.abort, 1);
});
