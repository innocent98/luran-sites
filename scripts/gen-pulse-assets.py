"""Flat, bold illustrations for the Pulse showcase (Danfo Strength Club). Run: python3 scripts/gen-pulse-assets.py
Palette: danfo yellow, black, signal red, white. Shapes only, no text, no external fonts."""
import pathlib
out = pathlib.Path(__file__).resolve().parent.parent / "public/assets/danfo-strength"
out.mkdir(parents=True, exist_ok=True)
Y, K, R, W = "#ffd60a", "#111111", "#e4261b", "#ffffff"

def svg(w, h, body, bg=Y):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" preserveAspectRatio="xMidYMid slice">'
            f'<defs><pattern id="dots" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="7" cy="7" r="2.4" fill="{K}" opacity=".16"/></pattern>'
            f'<pattern id="bus" width="120" height="120" patternUnits="userSpaceOnUse"><rect width="120" height="38" fill="{K}"/></pattern></defs>'
            f'<rect width="{w}" height="{h}" fill="{bg}"/>{body}</svg>')

def kettlebell(cx, cy, r, color=K, hole=Y):
    return (f'<g><path d="M{cx-r*.62} {cy-r*.55} C{cx-r*.62} {cy-r*1.7} {cx+r*.62} {cy-r*1.7} {cx+r*.62} {cy-r*.55}" fill="none" stroke="{color}" stroke-width="{r*.3}" stroke-linecap="round"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{color}"/><circle cx="{cx-r*.32}" cy="{cy-r*.3}" r="{r*.18}" fill="{W}" opacity=".35"/>'
            f'<rect x="{cx-r*.55}" y="{cy+r*.35}" width="{r*1.1}" height="{r*.16}" rx="{r*.08}" fill="{R}"/></g>')

def plate(cx, cy, r, fill=K, ring=R):
    return (f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{fill}"/><circle cx="{cx}" cy="{cy}" r="{r*.78}" fill="none" stroke="{ring}" stroke-width="{r*.07}"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r*.2}" fill="{Y}" stroke="{K}" stroke-width="{r*.03}"/>')

# hero: 1000x1250, big kettlebell over stacked plates, bus stripe band
hero = f'<rect width="1000" height="1250" fill="url(#dots)"/><rect y="880" width="1000" height="150" fill="url(#bus)" opacity="1"/>'
hero += f'<rect y="880" width="1000" height="150" fill="{K}"/><rect y="924" width="1000" height="62" fill="{Y}"/>'
hero += plate(250, 1010, 240) + plate(760, 1070, 190, ring=Y)
hero += kettlebell(500, 560, 300)
hero += f'<circle cx="840" cy="210" r="90" fill="{R}"/><rect x="80" y="150" width="180" height="26" fill="{K}"/><rect x="80" y="200" width="120" height="26" fill="{K}"/>'
(out / "hero.svg").write_text(svg(1000, 1250, hero))

def card(kind):
    b = f'<rect width="800" height="600" fill="url(#dots)"/>'
    if kind == "strength":
        b += f'<rect x="60" y="300" width="680" height="26" fill="{K}"/>' + plate(150, 313, 150) + plate(650, 313, 150) + f'<rect x="260" y="250" width="40" height="126" fill="{K}"/><rect x="500" y="250" width="40" height="126" fill="{K}"/>'
    elif kind == "conditioning":
        b += kettlebell(260, 360, 150) + kettlebell(540, 360, 150, color=R) + f'<rect y="500" width="800" height="100" fill="{K}"/>'
    else:
        b += f'<circle cx="400" cy="300" r="210" fill="{K}"/><circle cx="400" cy="300" r="130" fill="{Y}"/><circle cx="400" cy="300" r="50" fill="{R}"/>' + f'<rect y="520" width="800" height="80" fill="{K}"/>'
    return svg(800, 600, b)
for k in ("strength", "conditioning", "mobility"):
    (out / f"class-{k}.svg").write_text(card(k))

# wide banner 2100x800
wide = f'<rect width="2100" height="800" fill="url(#dots)"/><rect y="600" width="2100" height="200" fill="{K}"/><rect y="660" width="2100" height="40" fill="{Y}"/>'
for i, x in enumerate((260, 760, 1260, 1760)):
    wide += plate(x, 400, 170 if i % 2 == 0 else 130, ring=R if i % 2 == 0 else Y)
wide += kettlebell(1050, 380, 120, color=R)
(out / "wide.svg").write_text(svg(2100, 800, wide))
print("wrote", sorted(p.name for p in out.glob("*.svg")))
