import assert from "node:assert/strict";
import { test } from "node:test";
import { isPrivateAddress, NetPolicy } from "./net-policy";

test("isPrivateAddress covers loopback, private, link-local/metadata, CGNAT, IPv6 and mapped addresses", () => {
  for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::1", "2002:a9fe:a9fe::1", "::127.0.0.1", "::7f00:1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:db8::1", "ff02::1", "not-an-ip"]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "172.15.0.1", "100.63.0.1", "2606:4700:4700::1111", "93.184.216.34", "2002:0808:0808::1", "::ffff:8.8.8.8"]) assert.equal(isPrivateAddress(ip), false, ip);
});

test("NetPolicy: the tested origin and public IP literals pass; internal hosts and schemes do not", async () => {
  const p = new NetPolicy(["http://qa-1.localhost:3110"]);
  assert.equal(await p.allows("http://qa-1.localhost:3110/_next/x.js"), true);
  assert.equal(await p.allows("http://other.localhost:3110/"), false);
  assert.equal(await p.allows("http://localhost:5432/"), false);
  assert.equal(await p.allows("http://127.0.0.1:8000/admin"), false);
  assert.equal(await p.allows("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(await p.allows("http://[::1]/"), false);
  assert.equal(await p.allows("http://db.internal/"), false);
  assert.equal(await p.allows("https://8.8.8.8/"), true);
  assert.equal(await p.allows("file:///etc/passwd"), false);
  assert.equal(await p.allows("ftp://x.example/"), false);
  assert.equal(await p.allows("data:image/png;base64,AAAA"), true);
});

test("probe refuses a private IP literal without connecting (Node skips lookup for literals)", async () => {
  const { probe } = await import("./link-probe");
  assert.equal(await probe("http://127.0.0.1:9/x", { timeoutMs: 300 }), 0);
  assert.equal(await probe("http://[::1]:9/x", { timeoutMs: 300 }), 0);
  assert.equal(await probe("http://169.254.169.254/latest/meta-data", { timeoutMs: 300 }), 0);
  assert.equal(await probe("http://evil.localhost:9/", { timeoutMs: 300 }), 0);
});

test("NetPolicy: credentials in the URL, trailing-dot and mixed-case names, and every spelling of an internal address are refused", async () => {
  const p = new NetPolicy(["http://qa-1.localhost:3110"]);
  for (const u of ["http://user:pw@8.8.8.8/", "http://user@example.com/", "http://LOCALHOST/", "http://localhost./", "http://foo.LOCALHOST./", "http://2130706433/", "http://0x7f000001/", "http://0177.0.0.1/", "http://127.1/", "http://127.0.0.1./", "http://[::ffff:7f00:1]/", "http://[0:0:0:0:0:ffff:a9fe:a9fe]/", "HTTP://169.254.169.254/", "http://metadata.internal/"]) {
    assert.equal(await p.allows(u), false, u);
  }
});

test("NetPolicy: a name that resolves to ANY private address is refused, one that resolves only to public addresses passes", async () => {
  const resolver = ((h: string, _o: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) => {
    const map: Record<string, string[]> = { "a.example": ["93.184.216.34"], "mixed.example": ["93.184.216.34", "10.0.0.5"], "meta.example": ["169.254.169.254"], "v6.example": ["::1"] };
    cb(null, (map[h] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
  }) as never;
  const p = new NetPolicy([], resolver);
  assert.equal(await p.allows("https://a.example/x.png"), true);
  assert.equal(await p.allows("https://mixed.example/"), false);
  assert.equal(await p.allows("https://meta.example/"), false);
  assert.equal(await p.allows("https://v6.example/"), false);
  assert.equal(await p.allows("https://unresolvable.example/"), false);
});
