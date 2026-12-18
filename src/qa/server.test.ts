import assert from "node:assert/strict";
import { test } from "node:test";
import { hostAllowed, JobQueue } from "./server";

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
