#!/usr/bin/env python3
"""SVG artwork for the glow-salon showcase: abstract beauty art for a dark, precise design.
Deterministic. Usage: python3 scripts/gen-showcase-art-salon.py"""
import math, os, random

OUT = os.path.join(os.path.dirname(__file__), "..", "public", "assets", "glow-salon")
os.makedirs(OUT, exist_ok=True)
DEFS = '''<linearGradient id="cop" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f7c3b2"/><stop offset="0.5" stop-color="#e3917c"/><stop offset="1" stop-color="#9d5543"/></linearGradient>
<linearGradient id="tea" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b4f0e6"/><stop offset="1" stop-color="#3aa896"/></linearGradient>
<radialGradient id="orb" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="#ffd9cc"/><stop offset="0.45" stop-color="#e8a090"/><stop offset="1" stop-color="#5b2e3a"/></radialGradient>
<radialGradient id="glow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#e8a090" stop-opacity="0.55"/><stop offset="1" stop-color="#e8a090" stop-opacity="0"/></radialGradient>
<radialGradient id="glowT" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#7ed3c4" stop-opacity="0.4"/><stop offset="1" stop-color="#7ed3c4" stop-opacity="0"/></radialGradient>
<filter id="blur"><feGaussianBlur stdDeviation="40"/></filter>
<filter id="soft"><feGaussianBlur stdDeviation="2"/></filter>'''

def svg(name, w, h, body, bg="#0e1114"):
    with open(os.path.join(OUT, name), "w") as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" preserveAspectRatio="xMidYMid slice"><defs>{DEFS}</defs><rect width="{w}" height="{h}" fill="{bg}"/>{body}</svg>')

def glow(w, h, c1=(0.2, 0.15), c2=(0.85, 0.9)):
    return (f'<circle cx="{w*c1[0]}" cy="{h*c1[1]}" r="{w*0.55}" fill="url(#glow)"/><circle cx="{w*c2[0]}" cy="{h*c2[1]}" r="{w*0.5}" fill="url(#glowT)"/>')

def braids(w, h, seed=1, n=7):
    rnd = random.Random(seed); s = glow(w, h)
    bw = w / n
    for i in range(n):
        cx = bw * (i + 0.5); top = -40 + rnd.randint(-30, 10)
        y = top; k = 0
        while y < h + 40:
            for side, col in ((-1, "url(#cop)"), (1, "url(#cop)")):
                s += f'<ellipse cx="{cx + side*bw*0.13:.1f}" cy="{y+ (0 if side<0 else bw*0.16):.1f}" rx="{bw*0.2:.1f}" ry="{bw*0.13:.1f}" transform="rotate({side*38} {cx + side*bw*0.13:.1f} {y + (0 if side<0 else bw*0.16):.1f})" fill="{col}" stroke="#2b1418" stroke-width="2.5" opacity="{0.95 if (k+ (side>0))%2 else 0.8}"/>'
            y += bw * 0.3; k += 1
        s += f'<ellipse cx="{cx}" cy="{y}" rx="{bw*0.08}" ry="{bw*0.35}" fill="url(#cop)"/>'
    return s

def nails(w, h):
    s = glow(w, h, (0.8, 0.2), (0.2, 0.85)); cols = ["#f2b8a8", "#7ed3c4", "#e8e0d8", "#c9667a", "#2c3138"]
    for i, c in enumerate(cols):
        x = w * (0.12 + i * 0.19); y = h * (0.28 + (abs(i - 2)) * 0.07); nw, nh = w * 0.15, h * 0.34
        s += f'<g transform="rotate({(i-2)*7} {x+nw/2} {y+nh})"><path d="M{x} {y+nh} V{y+nh*0.35} Q{x} {y} {x+nw/2} {y} Q{x+nw} {y} {x+nw} {y+nh*0.35} V{y+nh} Z" fill="{c}"/><path d="M{x+nw*0.2} {y+nh*0.9} V{y+nh*0.35} Q{x+nw*0.2} {y+nh*0.1} {x+nw*0.4} {y+nh*0.07}" fill="none" stroke="#fff" stroke-opacity="0.55" stroke-width="{nw*0.08}" stroke-linecap="round"/></g>'
    s += f'<rect x="0" y="{h*0.8}" width="{w}" height="{h*0.2}" fill="#0b0e10"/>'
    return s

def lashes(w, h):
    s = glow(w, h, (0.5, 0.3), (0.2, 0.9)); cx, cy = w * 0.5, h * 0.72
    s += f'<path d="M{w*0.08} {cy} Q{cx} {cy+h*0.16} {w*0.92} {cy}" fill="none" stroke="#e8a090" stroke-width="5" stroke-linecap="round"/>'
    for i in range(37):
        t = i / 36; x = w * 0.08 + t * w * 0.84; y = cy + math.sin(t * math.pi) * h * 0.083
        ang = -math.pi / 2 + (t - 0.5) * 1.5; L = h * (0.16 + 0.22 * math.sin(t * math.pi))
        ex, ey = x + math.cos(ang) * L, y + math.sin(ang) * L
        s += f'<path d="M{x:.0f} {y:.0f} Q{(x+ex)/2 + (t-0.5)*60:.0f} {(y+ey)/2 - 30:.0f} {ex:.0f} {ey:.0f}" fill="none" stroke="#f2e6e0" stroke-opacity="0.9" stroke-width="3.4" stroke-linecap="round"/>'
    return s

def flow(w, h, seed=2):
    s = glow(w, h, (0.1, 0.8), (0.9, 0.1)); rnd = random.Random(seed)
    for i in range(46):
        t = i / 45; y0 = h * (0.1 + t * 0.8); amp = h * 0.12
        s += f'<path d="M-20 {y0:.0f} C{w*0.25:.0f} {y0-amp*(1-t)*2:.0f} {w*0.5:.0f} {y0+amp:.0f} {w*0.75:.0f} {y0-amp*0.4:.0f} S{w*1.05:.0f} {y0+amp*(0.5+t):.0f} {w*1.1:.0f} {y0:.0f}" fill="none" stroke="{"#f2b8a8" if i%3 else "#7ed3c4"}" stroke-opacity="{0.25+0.65*abs(math.sin(t*3)):.2f}" stroke-width="{2+rnd.random()*2:.1f}"/>'
    return s

def facial(w, h):
    s = glow(w, h, (0.3, 0.25), (0.8, 0.8))
    for cx, cy, r, c in [(0.38, 0.45, 0.3, "url(#orb)"), (0.66, 0.6, 0.2, "url(#tea)"), (0.5, 0.78, 0.12, "url(#cop)")]:
        s += f'<circle cx="{w*cx}" cy="{h*cy}" r="{w*r}" fill="{c}"/><ellipse cx="{w*(cx-r*0.35)}" cy="{h*(cy-r*0.45*w/h)}" rx="{w*r*0.28}" ry="{w*r*0.14}" fill="#fff" opacity="0.4" transform="rotate(-30 {w*(cx-r*0.35)} {h*(cy-r*0.45*w/h)})"/>'
    s += f'<path d="M{w*0.78} {h*0.14} Q{w*0.84} {h*0.26} {w*0.78} {h*0.3} Q{w*0.72} {h*0.26} {w*0.78} {h*0.14}Z" fill="url(#tea)" opacity="0.9"/>'
    return s

def orb(w, h):
    s = glow(w, h, (0.5, 0.45), (0.9, 0.95))
    cx, cy, r = w * 0.5, h * 0.46, w * 0.34
    for k in range(1, 7):
        s += f'<circle cx="{cx}" cy="{cy}" r="{r + k*w*0.05}" fill="none" stroke="#e8a090" stroke-opacity="{0.34/k:.2f}" stroke-width="2"/>'
    s += f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="url(#orb)"/><ellipse cx="{cx-r*0.35}" cy="{cy-r*0.4}" rx="{r*0.32}" ry="{r*0.16}" fill="#fff" opacity="0.42" transform="rotate(-35 {cx-r*0.35} {cy-r*0.4})"/>'
    s += f'<path d="M{w*0.12} {h*0.9} H{w*0.88}" stroke="#ffffff22"/>'
    return s

svg("hero.svg", 1000, 1200, flow(1000, 1200, 9) + orb(1000, 1200))
svg("braids.svg", 900, 1100, braids(900, 1100, 1, 7))
svg("braids-2.svg", 900, 900, braids(900, 900, 4, 11), "#12161a")
svg("nails.svg", 900, 900, nails(900, 900))
svg("lashes.svg", 900, 1100, lashes(900, 1100))
svg("flow.svg", 900, 1100, flow(900, 1100))
svg("facial.svg", 900, 900, facial(900, 900))
svg("about.svg", 900, 1000, flow(900, 1000, 7) + orb(900, 1000).replace("url(#glow)", "url(#glow)"))
svg("wide.svg", 1600, 700, flow(1600, 700, 3))
print("salon art written")
