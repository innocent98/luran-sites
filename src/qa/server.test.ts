import assert from "node:assert/strict";
import { test } from "node:test";
import { hostAllowed, JobQueue } from "./server";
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
