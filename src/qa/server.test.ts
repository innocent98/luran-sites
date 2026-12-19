import assert from "node:assert/strict";
import { test } from "node:test";
import { hostAllowed, JobQueue } from "./server";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { tmpdir } from "node:os";

test("hostAllowed: only allow-listed suffixes over http(s), no credentials", () => {
  const s = [".localhost", "preview.luran.example"];
  assert.equal(hostAllowed("http://qa-1.localhost:3110/", s), true);
  assert.equal(hostAllowed("https://preview.luran.example/x", s), true);
  assert.equal(hostAllowed("http://169.254.169.254/latest/meta-data", s), false);
  assert.equal(hostAllowed("http://evil.example/", s), false);
  assert.equal(hostAllowed("http://localhost.evil.example/", s), false);
  assert.equal(hostAllowed("http://user:pw@a.localhost/", s), false);
  assert.equal(hostAllowed("file:///etc/passwd", s), false);
  assert.equal(hostAllowed("not a url", s), false);
});

test("hostAllowed: a loopback render URL may only use the renderer's port", () => {
  assert.equal(hostAllowed("http://qa-1.localhost:3110/", [".localhost"], [3110]), true);
  assert.equal(hostAllowed("http://qa-1.localhost:5432/", [".localhost"], [3110]), false);
  assert.equal(hostAllowed("http://qa-1.localhost/", [".localhost"], [3110]), false);
});

test("JobQueue runs at most `limit` jobs at once, in order", async () => {
  const q = new JobQueue(1);
  const order: string[] = [];
  let active = 0;
  let maxActive = 0;
  const job = (name: string, ms: number) => q.run(async () => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, ms));
    order.push(name);
    active--;
  });
  await Promise.all([job("a", 30), job("b", 5), job("c", 5)]);
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.equal(maxActive, 1);
});

test("POST /qa answers 429 when the queue is full, before any browser is launched", async () => {
  const { startServer } = await import("./server");
  const { server, close } = startServer({ port: 0, host: "127.0.0.1", allowSpec: true, allowedLocalPorts: [3110], concurrency: 1, jobTimeoutMs: 1000, maxQueue: 0, recycleAfterJobs: 50, outDir: path.join(tmpdir(), "qa-test-out"), allowedHostSuffixes: [".localhost"], renderPort: 3110 });
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const res = await fetch(`http://127.0.0.1:${port}/qa`, { method: "POST", body: JSON.stringify({ renderUrl: "http://a.localhost:3110/" }) });
  assert.equal(res.status, 429);
  assert.match(((await res.json()) as { error: string }).error, /queue full/);
  const health = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(health.status, 200);
  await close();
});

test("a worker on a non-loopback address refuses to start without a token, and spec mode can be switched off", async () => {
  const { startServer } = await import("./server");
  const base = { port: 0, allowSpec: false, allowedLocalPorts: [3110], concurrency: 1, jobTimeoutMs: 1000, maxQueue: 10, recycleAfterJobs: 50, outDir: path.join(tmpdir(), "qa-test-out2"), allowedHostSuffixes: [".localhost"], renderPort: 3110 };
  assert.throws(() => startServer({ ...base, host: "0.0.0.0" }), /QA_TOKEN is required/);
  const { server, close } = startServer({ ...base, host: "127.0.0.1" });
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const res = await fetch(`http://127.0.0.1:${port}/qa`, { method: "POST", body: JSON.stringify({ spec: { a: 1 } }) });
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as { error: string }).error, /spec mode is disabled/);
  await close();
});

test("hostAllowed: https only, except a development *.localhost render URL", () => {
  const s = [".sites.example", ".localhost"];
  assert.equal(hostAllowed("https://shop.sites.example/?preview=1&pt=x", s), true);
  assert.equal(hostAllowed("http://shop.sites.example/", s), false, "a token and a secret must not cross the network in clear");
  assert.equal(hostAllowed("http://shop.sites.example:80/", s), false);
  assert.equal(hostAllowed("http://qa-1.localhost:3110/", s, [3110]), true, "development loopback keeps working");
  assert.equal(hostAllowed("http://localhost:3110/", ["localhost"], [3110]), true);
  assert.equal(hostAllowed("http://127.0.0.1:3110/", ["127.0.0.1"], [3110]), false, "an IP literal is never a tenant host");
});

test("tokenOk accepts either of two secrets (rotation), and nothing else", async () => {
  const { tokenOk } = await import("./server");
  assert.equal(tokenOk("Bearer new-secret", "old-secret,new-secret"), true);
  assert.equal(tokenOk("Bearer old-secret", "old-secret,new-secret"), true);
  assert.equal(tokenOk("Bearer old-secret", "old-secret"), true);
  assert.equal(tokenOk("Bearer other", "old-secret,new-secret"), false);
  assert.equal(tokenOk(undefined, "old-secret,new-secret"), false);
  assert.equal(tokenOk("Bearer ", "old-secret, ,"), false, "a blank entry in the list is not a secret");
  assert.equal(tokenOk("Bearer old-secret-and-more", "old-secret"), false);
});

test("splitRenderUrl separates the token from the origin and refuses a preview without one", async () => {
  const { splitRenderUrl } = await import("./server");
  assert.deepEqual(splitRenderUrl("https://shop.sites.example/about?preview=1&pt=abc.def.ghi"), { origin: "https://shop.sites.example", token: "abc.def.ghi" });
  assert.deepEqual(splitRenderUrl("https://shop.sites.example/"), { origin: "https://shop.sites.example", token: undefined });
  assert.ok("error" in splitRenderUrl("https://shop.sites.example/?preview=1"), "preview=1 without pt would check the published site");
  assert.ok("error" in splitRenderUrl("https://shop.sites.example/?preview=1&pt=a&pt=b"));
});

test("POST /qa: a preview URL without a token is 400; a draft that cannot be shown is 502 and the answer never contains the token", async () => {
  const { startServer } = await import("./server");
  const b64 = (v: string) => Buffer.from(v).toString("base64url");
  const token = [b64('{"alg":"EdDSA"}'), b64('{"sub":"site_x"}'), b64("not-a-real-signature")].join("."); // token-shaped, signs nothing
  const closed = await new Promise<number>((resolve) => {
    const s = http.createServer().listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      s.close(() => resolve(port)); // a port nothing listens on
    });
  });
  const { server, close } = startServer({ port: 0, host: "127.0.0.1", allowSpec: false, allowedLocalPorts: [closed], concurrency: 1, jobTimeoutMs: 20_000, maxQueue: 10, recycleAfterJobs: 50, outDir: path.join(tmpdir(), "qa-test-out3"), allowedHostSuffixes: [".localhost"], renderPort: closed, renderSecret: "s".repeat(30) });
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const post = (renderUrl: string) => fetch(`http://127.0.0.1:${port}/qa`, { method: "POST", body: JSON.stringify({ renderUrl }) });
  try {
  const noPt = await post(`http://shop.localhost:${closed}/?preview=1`);
  assert.equal(noPt.status, 400);
  assert.match(((await noPt.json()) as { error: string }).error, /no pt/);
  const unreachable = await post(`http://shop.localhost:${closed}/?preview=1&pt=${token}`);
  assert.equal(unreachable.status, 502);
  const text = await unreachable.text();
  assert.match(text, /preview_unavailable/);
  assert.ok(!text.includes(token) && !text.includes("pt="), "no token in the answer");
  assert.ok(!text.includes("s".repeat(30)), "no QA secret in the answer");
  } finally {
    await close();
  }
});
