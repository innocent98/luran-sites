import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright-core";

/** Newest cached Playwright Chromium (prefers the lighter headless shell). `QA_CHROMIUM_PATH` overrides. */
export function findChromium(): string | undefined {
  if (process.env.QA_CHROMIUM_PATH) return process.env.QA_CHROMIUM_PATH;
  try {
    const def = chromium.executablePath();
    if (existsSync(def)) return def;
  } catch {
    /* fall through to the cache scan */
  }
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, path.join(homedir(), "Library/Caches/ms-playwright"), path.join(homedir(), ".cache/ms-playwright")].filter(Boolean) as string[];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const dirs = readdirSync(root).sort().reverse();
    for (const d of dirs.filter((x) => x.startsWith("chromium_headless_shell-"))) {
      const base = path.join(root, d);
      for (const sub of readdirSync(base)) {
        const exe = path.join(base, sub, "chrome-headless-shell");
        if (existsSync(exe)) return exe;
      }
    }
    for (const d of dirs.filter((x) => /^chromium-\d+$/.test(x))) {
      const mac = path.join(root, d, "chrome-mac-arm64", "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
      if (existsSync(mac)) return mac;
      const linux = path.join(root, d, "chrome-linux", "chrome");
      if (existsSync(linux)) return linux;
    }
  }
  return undefined;
}

export async function launchBrowser(): Promise<Browser> {
  // --hide-scrollbars: without it the headless screenshot reserves a white 8px scrollbar gutter that is not part of the page
  // QA_HOST_RULES: Chromium host-resolver rules, e.g. "MAP *.localhost host.docker.internal" when the renderer runs on the Docker host
  const args = ["--hide-scrollbars", ...(process.env.QA_NO_SANDBOX === "1" ? ["--no-sandbox"] : []), ...(process.env.QA_HOST_RULES ? [`--host-resolver-rules=${process.env.QA_HOST_RULES}`] : [])];
  return chromium.launch({ headless: true, executablePath: findChromium(), args });
}
