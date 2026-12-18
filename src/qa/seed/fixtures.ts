/**
 * Synthetic assets for the seeded-defect benchmark, served by intercepting `https://qa-fixtures.test/*` in the
 * browser (nothing is written into the renderer's public folder and no network is used).
 */
import { PNG } from "pngjs";
import type { Page } from "playwright-core";

export const FIXTURE_HOST = "https://qa-fixtures.test";

function noisePng(w: number, h: number): Buffer {
  const png = new PNG({ width: w, height: h });
  let seed = 1234567;
  for (let i = 0; i < png.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0; // deterministic LCG so the byte size is stable run to run
    png.data[i] = seed & 255;
    png.data[i + 1] = (seed >> 8) & 255;
    png.data[i + 2] = (seed >> 16) & 255;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png, { deflateLevel: 1 });
}

function flatPng(w: number, h: number): Buffer {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    png.data[i] = 200 - Math.round((y / h) * 60);
    png.data[i + 1] = 180;
    png.data[i + 2] = 150 + Math.round((x / w) * 60);
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

let cache: Record<string, Buffer> | undefined;
function files() {
  return (cache ??= {
    "/huge.png": noisePng(1200, 800), // ~2.9 MB of incompressible pixels: the "uploaded a camera original" case
    "/large-flat.png": flatPng(1600, 1067), // small on disk, but 1600px wide where a thumbnail is shown
  });
}

export function fixtureBytes(name: string): number | undefined {
  return files()[name]?.length;
}

export async function mockFixtureHost(page: Page): Promise<void> {
  await page.route(`${FIXTURE_HOST}/**`, (route) => {
    const body = files()[new URL(route.request().url()).pathname];
    return body ? route.fulfill({ status: 200, contentType: "image/png", body }) : route.fulfill({ status: 404, body: "missing" });
  });
}
