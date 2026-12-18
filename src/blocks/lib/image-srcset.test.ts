import { test } from "node:test";
import assert from "node:assert/strict";
import { imageSrcSet } from "./image-srcset";

test("picsum: smaller widths keep the aspect ratio and the original is the largest candidate", () => {
  const s = imageSrcSet("https://picsum.photos/seed/abc/1200/800")!;
  assert.match(s, /https:\/\/picsum\.photos\/seed\/abc\/320\/213 320w/);
  assert.match(s, /\/seed\/abc\/1024\/683 1024w/);
  assert.ok(s.endsWith("https://picsum.photos/seed/abc/1200/800 1200w"));
  assert.ok(!s.includes("1280w"), "never upscale");
});

test("cloudinary: width transformation inserted after /upload/", () => {
  const s = imageSrcSet("https://res.cloudinary.com/demo/image/upload/v1/a/b.jpg")!;
  assert.match(s, /\/image\/upload\/w_320,c_limit,q_auto,f_auto\/v1\/a\/b\.jpg 320w/);
});

test("unsplash: width param", () => {
  const s = imageSrcSet("https://images.unsplash.com/photo-1?ixid=x")!;
  assert.match(s, /w=640/);
  assert.match(s, /ixid=x/);
});

test("unknown hosts, relative paths and http get no srcset (no proxying of arbitrary hosts)", () => {
  assert.equal(imageSrcSet("https://example.com/a.jpg"), undefined);
  assert.equal(imageSrcSet("/assets/a.svg"), undefined);
  assert.equal(imageSrcSet("http://picsum.photos/seed/a/1200/800"), undefined);
  assert.equal(imageSrcSet("https://picsum.photos.evil.example/seed/a/1200/800"), undefined);
  assert.equal(imageSrcSet("https://evil.example/?u=https://picsum.photos/a/1200/800"), undefined);
});
