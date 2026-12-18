/**
 * Screenshot preparation for vision models: a full-page PNG can be 360x8000 or 1280x6000, which a model would
 * downscale into mush. We cut it into tiles that stay legible and tell the model which page range and which
 * sections each tile shows.
 */
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";

export type Tile = { dataUrl: string; label: string; y0: number; y1: number; bytes: number };

type Bmp = { width: number; height: number; data: Buffer };

function resizeToWidth(src: Bmp, width: number): Bmp {
  if (width >= src.width) return src;
  const scale = width / src.width;
  const height = Math.max(1, Math.round(src.height * scale));
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy0 = Math.floor(y / scale);
    const sy1 = Math.max(sy0 + 1, Math.min(src.height, Math.floor((y + 1) / scale)));
    for (let x = 0; x < width; x++) {
      const sx0 = Math.floor(x / scale);
      const sx1 = Math.max(sx0 + 1, Math.min(src.width, Math.floor((x + 1) / scale)));
      let r = 0, g = 0, b = 0, n = 0;
      for (let yy = sy0; yy < sy1; yy++) for (let xx = sx0; xx < sx1; xx++) {
        const i = (yy * src.width + xx) * 4;
        r += src.data[i]; g += src.data[i + 1]; b += src.data[i + 2]; n++;
      }
      const o = (y * width + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
  }
  return { width, height, data: out };
}

function crop(src: Bmp, y0: number, y1: number): Buffer {
  const h = Math.min(src.height, y1) - y0;
  const png = new PNG({ width: src.width, height: h });
  src.data.copy(png.data, 0, y0 * src.width * 4, (y0 + h) * src.width * 4);
  return PNG.sync.write(png);
}

export type SectionBox = { id: string; type: string; y: number; h: number };

/**
 * @param fullPagePng path of the full-page screenshot
 * @param pageWidth   CSS width it was taken at (360, 1280)
 * @param opts.width  pixel width sent to the model (<= pageWidth)
 */
export function tileScreenshot(fullPagePng: string, pageWidth: number, sections: SectionBox[], opts: { width: number; tileHeight: number; maxTiles: number; name: string }): Tile[] {
  const full = PNG.sync.read(readFileSync(fullPagePng));
  const scaled = resizeToWidth({ width: full.width, height: full.height, data: full.data }, opts.width);
  const k = scaled.width / pageWidth; // page px -> image px
  const tiles: Tile[] = [];
  for (let y0 = 0; y0 < scaled.height && tiles.length < opts.maxTiles; y0 += opts.tileHeight) {
    const y1 = Math.min(scaled.height, y0 + opts.tileHeight);
    const buf = crop(scaled, y0, y1);
    const inView = sections.filter((s) => s.y * k < y1 && (s.y + s.h) * k > y0).map((s) => `${s.id} (${s.type})`);
    tiles.push({
      dataUrl: `data:image/png;base64,${buf.toString("base64")}`,
      label: `${opts.name} tile ${tiles.length + 1}: page y ${Math.round(y0 / k)}-${Math.round(y1 / k)} px; sections: ${inView.join(", ") || "none"}`,
      y0, y1, bytes: buf.length,
    });
  }
  const covered = tiles.length ? tiles[tiles.length - 1].y1 : 0;
  if (covered < scaled.height && tiles.length) tiles[tiles.length - 1].label += ` (page continues to y ${Math.round(scaled.height / k)}; not shown)`;
  return tiles;
}
