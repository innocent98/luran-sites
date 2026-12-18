"""Rasterises showcase SVGs that use SVG filters (feTurbulence / feDisplacementMap) to WebP.
Why: those filters are re-evaluated on the main thread when the image is decoded; on a throttled phone the adebayo-fashion
hero cost a 1.8 s long task (Lighthouse mobile performance 70, Total Blocking Time 1,250 ms). A raster photo-like asset is
what real tenants upload anyway. Run: python3 scripts/rasterise-art.py public/assets/adebayo-fashion/hero.svg ...
The SVG source is kept in git history; regenerate with scripts/gen-showcase-art-*.py if the art changes."""
import pathlib, re, subprocess, sys, tempfile
from PIL import Image
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
for arg in sys.argv[1:]:
    svg = pathlib.Path(arg).resolve()
    m = re.search(r'viewBox="0 0 (\d+) (\d+)"', svg.read_text()[:400])
    w, h = int(m.group(1)), int(m.group(2))
    with tempfile.TemporaryDirectory() as t:
        png = pathlib.Path(t) / "o.png"
        subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", f"--window-size={w},{h}", "--force-device-scale-factor=1", "--virtual-time-budget=4000", f"--screenshot={png}", f"file://{svg}"], check=True, capture_output=True)
        im = Image.open(png).convert("RGB")
        if im.size != (w, h): im = im.crop((0, 0, w, h))
        out = svg.with_suffix(".webp")
        im.save(out, "WEBP", quality=82, method=6)
        print(f"{svg.name}: {svg.stat().st_size//1024} KB svg -> {out.stat().st_size//1024} KB webp ({w}x{h})")
