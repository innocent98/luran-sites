# Evidence: the four corpus sites served by the renderer

`<slug>-360.png` and `<slug>-1280.png` for `store-fashion`, `portfolio-developer`, `law-firm`, `restaurant`: full-page screenshots of `fixtures/bundles/valid/<slug>.json` served by this renderer (dev server through the real proxy, mock API with `fixtures/bound/*` data), parts runtime loaded, **zero CSP violations** (the script exits non-zero on any). Regenerate with `scripts/bundle-evidence.ts` (steps in `docs/sop/bundle-renderer.md`, PR C). Images are the corpus' placeholder slots (no uploaded pictures in the mock data).
