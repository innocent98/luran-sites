/**
 * Pixel sampling of what is BEHIND text. The runner screenshots the page with every glyph made transparent;
 * for each text box we read a grid of pixels from that image, which resolves photos, gradients and scrims
 * that no computed-style walk can. Pure over a decoded RGBA buffer, so it is unit-tested with synthetic images.
 */
import { PNG } from "pngjs";
import type { Rgba } from "./color";
import type { Rect } from "./types";

export type Bitmap = { width: number; height: number; data: Uint8Array | Buffer };

export function decodePng(buf: Buffer): Bitmap {
  const png = PNG.sync.read(buf);
  return { width: png.width, height: png.height, data: png.data };
}

/** Up to cols*rows points spread over the rect (inset 10%), in page coordinates. Out-of-bitmap points are skipped. */
export function samplePixels(bmp: Bitmap, rect: Rect, cols = 10, rows = 3): Rgba[] {
  const out: Rgba[] = [];
  const insetX = Math.min(rect.w * 0.1, 4);
  const insetY = Math.min(rect.h * 0.15, 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = Math.round(rect.x + insetX + ((rect.w - 2 * insetX) * (c + 0.5)) / cols);
      const y = Math.round(rect.y + insetY + ((rect.h - 2 * insetY) * (r + 0.5)) / rows);
      // the outermost 2px column can hold a rasterisation edge artefact; it is never where text sits
      if (x < 0 || y < 0 || x >= bmp.width - 2 || y >= bmp.height) continue;
      const i = (y * bmp.width + x) * 4;
      out.push({ r: bmp.data[i], g: bmp.data[i + 1], b: bmp.data[i + 2], a: 1 });
    }
  }
  return out;
}
