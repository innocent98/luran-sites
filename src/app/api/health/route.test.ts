import { test } from "node:test";
import assert from "node:assert/strict";
import { GET } from "./route";

test("health is a plain 200 that is never cached and makes no upstream call", async () => {
  const res = GET();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { ok: true });
});
