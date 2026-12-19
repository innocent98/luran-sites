import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { makePublicOnlyLookup, NetPolicy, publicOnlyLookup } from "./net-policy";
import { safeFetch } from "./safe-fetch";

// A stands in for a public tenant-influenced host that answers with redirects; B is an "internal service" holding a secret.
let a: http.Server;
let b: http.Server;
let aOrigin = "";
let bOrigin = "";
let bHits = 0;
let aHits = 0;
let redirectTo = "";

/** Socket lookup that resolves every name to loopback: only used so the local servers can play the part of public hosts. */
const loopbackLookup = ((host: string, o: unknown, cb: (...x: unknown[]) => void) => {
  const done = typeof o === "function" ? (o as (...x: unknown[]) => void) : cb;
  const all = typeof o === "object" && o !== null && (o as { all?: boolean }).all;
  return all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4);
}) as unknown as typeof publicOnlyLookup;

before(async () => {
  b = http.createServer((_req, res) => {
    bHits++;
    res.end("SECRET");
  });
  a = http.createServer((req, res) => {
    aHits++;
    if (req.url === "/redir") {
      res.writeHead(302, { location: redirectTo });
      return res.end();
    }
    const hop = /^\/loop\/(\d+)$/.exec(req.url ?? "");
    if (hop) {
      res.writeHead(302, { location: `/loop/${Number(hop[1]) + 1}` });
      return res.end();
    }
    if (req.url === "/drip") {
      // a body that never ends and never pauses long enough to trip the idle timeout
      res.writeHead(200, { "content-type": "image/png" });
      const t = setInterval(() => res.write("x"), 50);
      res.on("close", () => clearInterval(t));
      return;
    }
    if (req.url === "/rel") {
      res.writeHead(301, { location: "/final" });
      return res.end();
    }
    res.writeHead(200, { "content-type": "image/png", "content-encoding": "gzip" });
    res.end("PNG");
  });
  await Promise.all([b, a].map((s) => new Promise<void>((r) => s.listen(0, "127.0.0.1", r))));
  aOrigin = `http://127.0.0.1:${(a.address() as AddressInfo).port}`;
  bOrigin = `http://127.0.0.1:${(b.address() as AddressInfo).port}`;
});
after(() => {
  a.close();
  b.close();
});

const policyForA = () => new NetPolicy([aOrigin]);
const opts = (extra = {}) => ({ policy: policyForA(), lookup: loopbackLookup, timeoutMs: 2000, ...extra });

test("a plain response is returned, and a relative redirect on the same host is followed", async () => {
  const r = await safeFetch(`${aOrigin}/rel`, opts());
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.status, 200);
    assert.equal(r.body.toString(), "PNG");
    assert.equal(r.hops, 1);
    assert.equal(r.headers["content-encoding"], undefined, "hop-by-hop and encoding headers are not replayed to the page");
  }
});

test("a redirect from an allowed host to 127.0.0.1 (an internal service) is refused before any request is made", async () => {
  bHits = 0;
  redirectTo = `${bOrigin}/admin`;
  const r = await safeFetch(`${aOrigin}/redir`, opts());
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "blocked");
  assert.equal(bHits, 0, "the internal server must never receive the request");
});

for (const target of ["http://169.254.169.254/latest/meta-data/", "http://[::1]:9/", "http://10.0.0.5/", "http://192.168.1.1/", "http://172.16.0.9/", "http://[fd00::1]/", "http://[::ffff:127.0.0.1]/", "http://[::ffff:a9fe:a9fe]/"]) {
  test(`a redirect to ${target} is refused`, async () => {
    redirectTo = target;
    const r = await safeFetch(`${aOrigin}/redir`, opts());
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.reason, "blocked");
  });
}

test("redirect targets written as decimal, hex, octal, trailing-dot or mixed-case addresses are normalised and refused", async () => {
  for (const target of ["http://2130706433/", "http://0x7f.0.0.1/", "http://0177.0.0.1/", "http://017700000001/", "http://127.1/", "http://LOCALHOST:9/", "http://localhost.:9/", "http://127.0.0.1./", "HtTp://169.254.169.254/", "http://2852039166/"]) {
    redirectTo = target;
    const r = await safeFetch(`${aOrigin}/redir`, opts());
    assert.equal(r.ok, false, target);
  }
});

test("redirects to other schemes, or to a URL with credentials, are refused", async () => {
  for (const target of ["file:///etc/passwd", "ftp://example.com/x", "gopher://example.com/", "javascript:alert(1)", "http://user:pw@8.8.8.8/", "https://8.8.8.8:pw@example.com/"]) {
    redirectTo = target;
    const r = await safeFetch(`${aOrigin}/redir`, opts());
    assert.equal(r.ok, false, target);
  }
});

test("a redirect to a hostname that RESOLVES to a private address is refused by the policy", async () => {
  const resolver = ((host: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: host === "internal-alias.example" ? "10.0.0.5" : "93.184.216.34", family: 4 }])) as never;
  const policy = new NetPolicy([aOrigin], resolver);
  redirectTo = "http://internal-alias.example/admin";
  const r = await safeFetch(`${aOrigin}/redir`, { policy, lookup: loopbackLookup, timeoutMs: 2000 });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "blocked");
});

test("DNS rebinding: a name that the policy saw as public but that the socket resolves to a private address never connects", async () => {
  // the policy's own lookup answers with a public address; the socket-level lookup (the one the connection uses) answers privately
  const publicAnswer = ((_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: "93.184.216.34", family: 4 }])) as never;
  const privateAnswer = ((_h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: "127.0.0.1", family: 4 }])) as never;
  const policy = new NetPolicy([], publicAnswer);
  bHits = 0;
  const port = (b.address() as AddressInfo).port;
  const r = await safeFetch(`http://rebind.example:${port}/`, { policy, lookup: makePublicOnlyLookup(privateAnswer), timeoutMs: 2000 });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "network");
  assert.equal(bHits, 0);
});

test("a redirect chain longer than the cap stops at the cap instead of looping", async () => {
  aHits = 0;
  const r = await safeFetch(`${aOrigin}/loop/0`, opts({ maxHops: 5 }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "too_many_redirects");
  assert.equal(aHits, 6, "the first request plus five redirects, then it gives up");
});

test("the first URL is checked too: private literals, odd schemes and credentials never reach the network", async () => {
  aHits = 0;
  for (const url of ["http://127.0.0.1:1/", "http://[::1]/", "file:///etc/passwd", "ftp://x.example/", "http://u:p@8.8.8.8/", "not a url"]) {
    const r = await safeFetch(url, { policy: new NetPolicy([]), timeoutMs: 500 });
    assert.equal(r.ok, false, url);
  }
});

test("a response that trickles bytes forever is cut at the overall deadline, not held until the idle timeout", async () => {
  const t0 = Date.now();
  const r = await safeFetch(`${aOrigin}/drip`, opts({ timeoutMs: 5000, totalTimeoutMs: 400, maxBytes: 1_000_000 }));
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, "network");
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
});
