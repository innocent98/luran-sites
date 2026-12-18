import assert from "node:assert/strict";
import { test } from "node:test";
import { PNG } from "pngjs";
import { decodePng, samplePixels } from "./sample";

function solid(w: number, h: number, rgb: [number, number, number], block?: { x: number; y: number; w: number; h: number; rgb: [number, number, number] }) {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const inB = block && x >= block.x && x < block.x + block.w && y >= block.y && y < block.y + block.h;
      const c = inB ? block!.rgb : rgb;
      const i = (y * w + x) * 4;
      png.data[i] = c[0]; png.data[i + 1] = c[1]; png.data[i + 2] = c[2]; png.data[i + 3] = 255;
    }
  return PNG.sync.write(png);
}

test("samplePixels reads the colour behind a rect and stays inside the bitmap", () => {
  const bmp = decodePng(solid(100, 100, [255, 255, 255], { x: 50, y: 0, w: 50, h: 100, rgb: [0, 0, 0] }));
  const left = samplePixels(bmp, { x: 5, y: 5, w: 30, h: 20 });
  assert.ok(left.length > 0 && left.every((p) => p.r === 255));
  const straddle = samplePixels(bmp, { x: 40, y: 5, w: 30, h: 20 });
  assert.ok(straddle.some((p) => p.r === 0) && straddle.some((p) => p.r === 255));
  assert.equal(samplePixels(bmp, { x: 500, y: 500, w: 10, h: 10 }).length, 0);
});
