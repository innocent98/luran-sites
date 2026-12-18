"""Self-hosts the 20 font pairings. Run: python3 scripts/gen-fonts.py   (needs network; output is committed)

Why not next/font: it emits every imported family's @font-face and preload for EVERY page (measured: 21 CSS files,
263 @font-face rules and 107 font preloads per page with 20 pairings, even through dynamic imports). Here each site
loads only the families of its own pairing.

For every family: fetch Google's css2 (woff2), keep the latin, latin-ext and vietnamese subsets (Yoruba letters such
as ọ, ẹ, ṣ live in the latter two; browsers fetch those files only when such characters appear), download the files
to public/fonts/ (content-hashed names, served immutable), write public/fonts/<family>.<hash>.css, and emit
src/theme/font-manifest.ts + src/theme/pairings.ts. Fonts are SIL OFL; self-hosting is permitted."""
import hashlib, json, glob, pathlib, re, urllib.parse, urllib.request

root = pathlib.Path(__file__).resolve().parent.parent
data = json.load(open(glob.glob(str(root / "node_modules/next/dist/compiled/@next/font/dist/google/font-data.json"))[0]))

# id, display, body (None = same family), label ('display'|'body'), kind, display opts, body opts, description
P = [
 ("editorial-serif", "Instrument Serif", "Instrument Sans", "body", "serif", {"weight": "400", "style": ["normal", "italic"]}, {}, "Editorial: high-contrast display serif over a clean sans"),
 ("modern-sans", "Plus Jakarta Sans", "DM Sans", "display", "sans", {}, {}, "Modern: friendly geometric sans"),
 ("friendly-rounded", "Fredoka", "Nunito", "body", "sans", {}, {}, "Rounded: soft and playful"),
 ("bold-grotesk", "Archivo", "Work Sans", "display", "sans", {"axes": ["wdth"]}, {}, "Bold: wide grotesk headlines"),
 ("classic-serif", "Playfair Display", "Source Serif 4", "body", "serif", {}, {}, "Classic: transitional serif, long-form friendly"),
 ("tech-mono", "JetBrains Mono", "IBM Plex Sans", "display", "mono", {}, {}, "Technical: monospaced display"),
 ("luxe-display", "Cormorant Garamond", "Jost", "body", "serif", {"weight": ["500", "600", "700"]}, {}, "Luxe: light garamond display, geometric body (fashion, beauty)"),
 ("warm-humanist", "Fraunces", "Figtree", "body", "serif", {}, {}, "Warm: soft wonky serif, friendly sans (food, craft)"),
 ("geometric-clean", "Outfit", "Inter", "display", "sans", {}, {}, "Clean: geometric display, neutral body"),
 ("soft-serif", "Lora", "Mulish", "body", "serif", {}, {}, "Soft: calligraphic serif, rounded body (wellness, education)"),
 ("condensed-impact", "Oswald", "Roboto", "display", "sans", {}, {}, "Impact: condensed display (fitness, events)"),
 ("magazine-serif", "DM Serif Display", "DM Sans", "body", "serif", {"weight": "400"}, {}, "Magazine: heavy display serif"),
 ("swiss-neutral", "Inter Tight", "Inter", "display", "sans", {}, {}, "Swiss: tight neutral grotesk (agencies, professional)"),
 ("space-tech", "Space Grotesk", "IBM Plex Sans", "display", "sans", {}, {"weight": ["400", "500", "600"]}, "Space: quirky grotesk for tech and creative"),
 ("market-poppins", "Poppins", None, "display", "sans", {"weight": ["400", "500", "600", "700"]}, {}, "Market: Poppins everywhere, the familiar look of Nigerian small-business sites"),
 ("market-montserrat", "Montserrat", "Open Sans", "display", "sans", {}, {}, "Market: Montserrat headlines, Open Sans body, very familiar and legible"),
 ("didone-fashion", "Bodoni Moda", "Lato", "body", "serif", {}, {"weight": ["400", "700"]}, "Didone: high-fashion contrast (boutiques, tailors)"),
 ("zine-mono", "Space Mono", "Libre Franklin", "display", "mono", {"weight": ["400", "700"]}, {}, "Zine: typewriter display"),
 ("sturdy-slab", "Roboto Slab", "Roboto", "body", "serif", {}, {}, "Sturdy: slab serif (trades, hardware, logistics)"),
 ("humanist-trust", "Merriweather", "Source Sans 3", "body", "serif", {"weight": ["400", "700"]}, {}, "Trust: readable serif, humanist sans (legal, finance, clinics)"),
]


UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
KEEP = {"latin", "latin-ext", "vietnamese"}
ITALIC = {"Instrument Serif", "Playfair Display", "Source Serif 4", "Cormorant Garamond", "Fraunces", "Lora", "Bodoni Moda", "Merriweather"}
STATIC_PICK = {"Poppins": ["400", "500", "600", "700"], "Lato": ["400", "700"], "Space Mono": ["400", "700"], "Instrument Serif": ["400"], "DM Serif Display": ["400"]}
slug = lambda n: re.sub(r"[^a-z0-9]+", "-", n.lower()).strip("-")
pub = root / "public" / "fonts"
pub.mkdir(parents=True, exist_ok=True)
for f in pub.glob("*"): f.unlink()

def get(url, binary=False):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    b = urllib.request.urlopen(req, timeout=60).read()
    return b if binary else b.decode()

def css2_url(name):
    meta = data[name]
    ital = name in ITALIC
    if name == "Archivo":
        spec = "wdth,wght@62..125,100..900"
        axes = None
    elif "variable" in meta["weights"]:
        w = next(a for a in meta["axes"] if a["tag"] == "wght")
        rng = f"{int(w['min'])}..{int(w['max'])}"
        spec = f"ital,wght@0,{rng};1,{rng}" if ital else f"wght@{rng}"
    else:
        ws = STATIC_PICK.get(name) or [x for x in meta["weights"] if x in ("400", "500", "600", "700")]
        if ital: spec = "ital,wght@" + ";".join([f"0,{w}" for w in ws] + [f"1,{w}" for w in ws])
        else: spec = "wght@" + ";".join(ws)
    return f"https://fonts.googleapis.com/css2?family={urllib.parse.quote(name)}:{spec}&display=swap"

families = sorted({p[1] for p in P} | {p[2] for p in P if p[2]})
manifest = {}
for name in families:
    css = get(css2_url(name))
    blocks = re.findall(r"/\* ([\w-]+) \*/\s*@font-face \{(.*?)\}", css, re.S)
    out_css, latin = [], []
    for subset, body in blocks:
        if subset not in KEEP: continue
        url = re.search(r"url\((https://[^)]+\.woff2)\)", body).group(1)
        style = re.search(r"font-style:\s*(\w+)", body).group(1)
        weight = re.search(r"font-weight:\s*([\d ]+);", body).group(1).strip()
        stretch = re.search(r"font-stretch:\s*([\d% ]+);", body)
        urange = re.search(r"unicode-range:\s*([^;]+);", body).group(1).strip()
        blob = get(url, True)
        fn = f"{slug(name)}-{subset}-{style}-{weight.replace(' ', '_')}-{hashlib.sha1(blob).hexdigest()[:8]}.woff2"
        (pub / fn).write_bytes(blob)
        out_css.append(
            f'@font-face{{font-family:"{name}";font-style:{style};font-weight:{weight};'
            + (f"font-stretch:{stretch.group(1).strip()};" if stretch else "")
            + f'font-display:swap;src:url(/fonts/{fn}) format("woff2");unicode-range:{urange}}}'
        )
        if subset == "latin" and style == "normal": latin.append((weight, f"/fonts/{fn}"))
    text = "\n".join(out_css) + "\n"
    cfile = f"{slug(name)}.{hashlib.sha1(text.encode()).hexdigest()[:8]}.css"
    (pub / cfile).write_text(text)
    # preload at most two latin files per family (lightest and heaviest weight present)
    latin.sort(key=lambda t: int(t[0].split()[0]))
    pre = [latin[0][1]] + ([latin[-1][1]] if len(latin) > 1 and latin[-1][1] != latin[0][1] else [])
    manifest[name] = {"css": f"/fonts/{cfile}", "preload": pre}
    print(f"{name:20} {len(out_css):3} faces  {sum(1 for _ in pub.glob(slug(name)+'-*'))} files")

SERIF_BODY = {"Source Serif 4"}
rows, fam_of = [], {}
for id_, d, b, label, kind, *_ in P:
    body_font = b or d
    body_kind = kind if not b else ("serif" if b in SERIF_BODY else "sans")
    lab_font, lab_kind = (d, kind) if label == "display" else (body_font, body_kind)
    rows.append((id_, d, kind, body_font, body_kind, lab_font, lab_kind))
    fam_of[id_] = sorted({d, body_font})
def stack(font, kind): return f'`"{font}", ${{{kind.upper()}}}`'
(root / "src/theme/pairings.ts").write_text(
'''// GENERATED by scripts/gen-fonts.py: do not edit. Maps `theme.fonts` to CSS font stacks.
import type { Theme } from "@/spec";

export type Pairing = { display: string; body: string; label: string };

const SERIF = 'Georgia, "Times New Roman", serif';
const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, monospace';

export const PAIRINGS: Record<Theme["fonts"], Pairing> = {
''' + "".join(f'  "{i}": {{ display: {stack(d,k)}, body: {stack(b,bk)}, label: {stack(l,lk)} }},\n' for i,d,k,b,bk,l,lk in rows) + "};\n")
(root / "src/theme/font-manifest.ts").write_text(
"// GENERATED by scripts/gen-fonts.py: do not edit. Self-hosted font files live in public/fonts (content-hashed, served immutable).\n"
'import type { Theme } from "@/spec";\n\n'
"export const FAMILIES: Record<string, { css: string; preload: string[] }> = " + json.dumps(manifest, indent=2) + ";\n\n"
"export const PAIRING_FAMILIES: Record<Theme[\"fonts\"], string[]> = " + json.dumps(fam_of, indent=2) + ";\n")
print("pairings", len(P), "families", len(families), "bytes", sum(f.stat().st_size for f in pub.glob("*.woff2")))
