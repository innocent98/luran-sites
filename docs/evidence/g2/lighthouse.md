# Lighthouse (mobile, simulated slow 4G + 4x CPU, Lighthouse 12, headless Chrome, production build served locally)

Targets: performance 90, accessibility 95, SEO 95. One run per site, home page, no averaging.

| Site | Perf | A11y | SEO | Best practices | FCP | LCP | TBT | CLS | Transfer (KB) |
|---|---|---|---|---|---|---|---|---|---|
| adebayo-fashion | 92 | 100 | 100 | 100 | 1.2 s | 3.4 s | 10 ms | 0 | 413 |
| danfo-strength | 96 | 100 | 100 | 100 | 1.2 s | 2.8 s | 20 ms | 0 | 269 |
| gen-lex-and-partners | 90 | 100 | 100 | 100 | 0.9 s | 3.7 s | 30 ms | 0 | 354 |
| glow-salon | 95 | 100 | 100 | 100 | 1.2 s | 2.9 s | 20 ms | 0 | 309 |
| mama-nkechi-kitchen | 94 | 100 | 100 | 100 | 1.4 s | 3.0 s | 20 ms | 0 | 312 |

Notes: `gen-lex-and-partners` is a blueprint-generated site whose images are remote picsum.photos URLs (two redirects on the emulated network); the showcases use local assets. Its performance score varied from 78 to 90 across six runs today (86-87 before the hero preload fix, 89, 89, then 90 here), so it is borderline against the 90 target and depends on the stock-photo host's response time. The four showcases were stable within 2 points across runs. Before the fixes in this slice adebayo-fashion scored 70 (SVG filter art, see `docs/sop/renderer-blocks-variants-pulse.md`).
