import assert from "node:assert/strict";
import { test } from "node:test";
import { isPrivateAddress, NetPolicy } from "./net-policy";

test("isPrivateAddress covers loopback, private, link-local/metadata, CGNAT, IPv6 and mapped addresses", () => {
  for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1"]) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "172.15.0.1", "100.63.0.1", "2606:4700:4700::1111", "93.184.216.34"]) assert.equal(isPrivateAddress(ip), false, ip);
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
