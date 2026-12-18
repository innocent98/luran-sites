#!/usr/bin/env python3
"""SVG artwork for the mama-nkechi-kitchen showcase: top-down flat illustrations of Nigerian dishes.
Deterministic. Usage: python3 scripts/gen-showcase-art-kitchen.py"""
import math, os, random

OUT = os.path.join(os.path.dirname(__file__), "..", "public", "assets", "mama-nkechi-kitchen")
os.makedirs(OUT, exist_ok=True)
GRAD = '''<radialGradient id="rj" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="#f26b34"/><stop offset="1" stop-color="#c63d17"/></radialGradient>
<radialGradient id="rsoup" cx="45%" cy="40%" r="70%"><stop offset="0" stop-color="#7d9a34"/><stop offset="1" stop-color="#4c6322"/></radialGradient>
<radialGradient id="rzobo" cx="40%" cy="40%" r="70%"><stop offset="0" stop-color="#c2183e"/><stop offset="1" stop-color="#7d0c26"/></radialGradient>
<radialGradient id="ryam" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="#fffaf0"/><stop offset="1" stop-color="#e7dcc3"/></radialGradient>
<radialGradient id="rplate" cx="50%" cy="45%" r="60%"><stop offset="0.82" stop-color="#ffffff"/><stop offset="1" stop-color="#ece7e0"/></radialGradient>
<filter id="sh" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#5a2a10" flood-opacity="0.22"/></filter>
<filter id="sh2" x="-20%" y="-20%" width="140%" height="150%"><feDropShadow dx="0" dy="5" stdDeviation="5" flood-color="#5a2a10" flood-opacity="0.28"/></filter>'''

def svg(name, w, h, body, bg):
    with open(os.path.join(OUT, name), "w") as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" preserveAspectRatio="xMidYMid slice"><defs>{GRAD}</defs><rect width="{w}" height="{h}" fill="{bg}"/>{body}</svg>')

def dots(rnd, cx, cy, r, n, cols, rmin=3, rmax=7):
    s = ""
    for _ in range(n):
        a, d = rnd.random() * 2 * math.pi, math.sqrt(rnd.random()) * r
        s += f'<ellipse cx="{cx+math.cos(a)*d:.1f}" cy="{cy+math.sin(a)*d:.1f}" rx="{rnd.uniform(rmin,rmax):.1f}" ry="{rnd.uniform(rmin*0.6,rmax*0.7):.1f}" transform="rotate({rnd.randint(0,180)} {cx+math.cos(a)*d:.1f} {cy+math.sin(a)*d:.1f})" fill="{rnd.choice(cols)}"/>'
    return s

def plate(cx, cy, r):
    return f'<g filter="url(#sh)"><circle cx="{cx}" cy="{cy}" r="{r}" fill="url(#rplate)"/></g><circle cx="{cx}" cy="{cy}" r="{r*0.84}" fill="none" stroke="#e8e2d8" stroke-width="3"/>'

def jollof(cx, cy, k=1, seed=1):
    rnd = random.Random(seed); r = 330 * k
    s = plate(cx, cy, r)
    s += f'<circle cx="{cx-20*k}" cy="{cy-10*k}" r="{215*k}" fill="url(#rj)"/>'
    s += dots(rnd, cx - 20 * k, cy - 10 * k, 205 * k, int(320 * k), ["#f58a4b", "#b2331a", "#f7a15f", "#d8431d"], 4 * k, 8 * k)
    for i in range(6):
        a = math.radians(-20 + i * 24)
        px, py = cx + 150 * k + math.cos(a) * 95 * k, cy + 150 * k + math.sin(a) * 60 * k
        s += f'<g filter="url(#sh2)"><ellipse cx="{px:.0f}" cy="{py:.0f}" rx="{44*k}" ry="{25*k}" transform="rotate({math.degrees(a)+40:.0f} {px:.0f} {py:.0f})" fill="#e9b13c" stroke="#8a5a14" stroke-width="{3*k}"/></g>'
    s += f'<g filter="url(#sh2)"><ellipse cx="{cx+120*k}" cy="{cy-150*k}" rx="{92*k}" ry="{58*k}" transform="rotate(-35 {cx+120*k} {cy-150*k})" fill="#a8541f"/><ellipse cx="{cx+110*k}" cy="{cy-158*k}" rx="{60*k}" ry="{30*k}" transform="rotate(-35 {cx+110*k} {cy-158*k})" fill="#c9702b"/><circle cx="{cx+196*k}" cy="{cy-200*k}" r="{16*k}" fill="#f4eee2"/></g>'
    s += f'<g filter="url(#sh2)"><circle cx="{cx-160*k}" cy="{cy+190*k}" r="{44*k}" fill="#d83a2c"/><circle cx="{cx-160*k}" cy="{cy+190*k}" r="{30*k}" fill="#ef6a54"/></g><path d="M{cx-250*k} {cy-190*k} a{50*k} {50*k} 0 0 1 {100*k} 0z" transform="rotate(-20 {cx-200*k} {cy-190*k})" fill="#9ccc3e"/>'
    return s

def egusi(cx, cy, k=1, seed=2):
    rnd = random.Random(seed); r = 330 * k
    s = f'<g filter="url(#sh)"><circle cx="{cx}" cy="{cy}" r="{r}" fill="#7a4524"/></g><circle cx="{cx}" cy="{cy}" r="{r*0.92}" fill="#5e3319"/><circle cx="{cx}" cy="{cy}" r="{r*0.82}" fill="url(#rsoup)"/>'
    s += dots(rnd, cx, cy, r * 0.78, int(150 * k), ["#e8d9a0", "#d9c47a", "#f0e4b3"], 9 * k, 18 * k)
    s += dots(rnd, cx, cy, r * 0.78, int(90 * k), ["#e28b1d", "#d1761a"], 4 * k, 8 * k)
    for _ in range(14):
        a, d = rnd.random() * 6.28, rnd.random() * r * 0.7
        px, py = cx + math.cos(a) * d, cy + math.sin(a) * d
        s += f'<ellipse cx="{px:.0f}" cy="{py:.0f}" rx="{28*k}" ry="{12*k}" transform="rotate({rnd.randint(0,180)} {px:.0f} {py:.0f})" fill="#2f5a1f" opacity="0.9"/>'
    for _ in range(5):
        a, d = rnd.random() * 6.28, rnd.random() * r * 0.45
        px, py = cx + math.cos(a) * d, cy + math.sin(a) * d
        s += f'<rect x="{px-34*k:.0f}" y="{py-26*k:.0f}" width="{68*k}" height="{52*k}" rx="{14*k}" fill="#8a3a1a" transform="rotate({rnd.randint(0,90)} {px:.0f} {py:.0f})"/>'
    return s

def yam(cx, cy, k=1):
    s = f'<g filter="url(#sh)"><circle cx="{cx}" cy="{cy}" r="{185*k}" fill="#f3efe6"/></g><circle cx="{cx}" cy="{cy}" r="{150*k}" fill="url(#ryam)" filter="url(#sh2)"/>'
    return s

def suya(cx, cy, k=1, seed=3):
    rnd = random.Random(seed)
    s = f'<g filter="url(#sh)"><rect x="{cx-360*k}" y="{cy-300*k}" width="{720*k}" height="{600*k}" rx="{26*k}" fill="#f4efe3" transform="rotate(-4 {cx} {cy})"/></g>'
    for i in range(7):
        s += f'<path d="M{cx-330*k} {cy-250*k+i*80*k} H{cx+330*k}" stroke="#d9d2c0" stroke-width="{3*k}" transform="rotate(-4 {cx} {cy})"/>'
    for j, off in enumerate([-120, 10, 140]):
        y0 = cy + off * k
        s += f'<g transform="rotate({-8+j*5} {cx} {y0})"><rect x="{cx-330*k}" y="{y0-5*k}" width="{660*k}" height="{10*k}" rx="{5*k}" fill="#c69a5e"/>'
        for m in range(6):
            x = cx - 250 * k + m * 90 * k
            s += f'<g filter="url(#sh2)"><rect x="{x}" y="{y0-38*k}" width="{74*k}" height="{76*k}" rx="{16*k}" fill="#8b4a1f"/></g>'
            s += dots(rnd, x + 37 * k, y0, 32 * k, 14, ["#d2461e", "#e8892b", "#f1c46a"], 2.5 * k, 4.5 * k)
        s += '</g>'
    for i in range(5):
        px, py = cx - 250 * k + i * 90 * k, cy + 235 * k
        s += f'<circle cx="{px}" cy="{py}" r="{34*k}" fill="none" stroke="#8e4f9e" stroke-width="{9*k}" opacity="0.9"/>'
    s += f'<g filter="url(#sh2)"><circle cx="{cx+260*k}" cy="{cy-220*k}" r="{54*k}" fill="#d93b2b"/><circle cx="{cx+260*k}" cy="{cy-220*k}" r="{40*k}" fill="#ee6a52"/></g>'
    return s

def smallchops(cx, cy, k=1, seed=4):
    rnd = random.Random(seed); r = 340 * k
    s = f'<g filter="url(#sh)"><circle cx="{cx}" cy="{cy}" r="{r}" fill="#b98550"/></g><circle cx="{cx}" cy="{cy}" r="{r*0.93}" fill="#c99863"/>'
    for i in range(0, 360, 20):
        a = math.radians(i); s += f'<path d="M{cx} {cy} L{cx+math.cos(a)*r*0.93:.0f} {cy+math.sin(a)*r*0.93:.0f}" stroke="#00000010" stroke-width="{4*k}"/>'
    # puff puff cluster
    for _ in range(14):
        a, d = rnd.random() * 6.28, rnd.random() * 120 * k
        px, py = cx - 120 * k + math.cos(a) * d, cy - 90 * k + math.sin(a) * d
        s += f'<g filter="url(#sh2)"><circle cx="{px:.0f}" cy="{py:.0f}" r="{46*k}" fill="#e0a13a"/></g><circle cx="{px-12*k:.0f}" cy="{py-14*k:.0f}" r="{14*k}" fill="#f3c776" opacity="0.8"/>'
    # spring rolls
    for i in range(4):
        x, y = cx + 50 * k, cy + 70 * k + i * 54 * k
        s += f'<g filter="url(#sh2)"><rect x="{x}" y="{y}" width="{170*k}" height="{42*k}" rx="{21*k}" fill="#d9942b" transform="rotate(-12 {x} {y})"/></g>'
    # samosas
    for i in range(3):
        x, y = cx - 220 * k + i * 90 * k, cy + 150 * k + (i % 2) * 20 * k
        s += f'<g filter="url(#sh2)"><path d="M{x} {y+74*k} L{x+40*k} {y} L{x+80*k} {y+74*k}Z" fill="#c9852a" stroke="#a96a1c" stroke-width="{4*k}" stroke-linejoin="round"/></g>'
    s += f'<g filter="url(#sh2)"><circle cx="{cx+190*k}" cy="{cy-150*k}" r="{58*k}" fill="#fff"/><circle cx="{cx+190*k}" cy="{cy-150*k}" r="{44*k}" fill="#c9371f"/></g>'
    return s

def zobo(cx, cy, k=1, seed=5):
    rnd = random.Random(seed); s = ""
    for dx, dy, rr in [(-130, 20, 210), (190, -40, 170)]:
        x, y, r = cx + dx * k, cy + dy * k, rr * k
        s += f'<g filter="url(#sh)"><circle cx="{x}" cy="{y}" r="{r}" fill="#fff" opacity="0.9"/></g><circle cx="{x}" cy="{y}" r="{r*0.92}" fill="url(#rzobo)"/><circle cx="{x}" cy="{y}" r="{r*0.92}" fill="none" stroke="#ffffff55" stroke-width="{5*k}"/>'
        for _ in range(5):
            a, d = rnd.random() * 6.28, rnd.random() * r * 0.55
            px, py = x + math.cos(a) * d, y + math.sin(a) * d
            s += f'<rect x="{px-30*k:.0f}" y="{py-30*k:.0f}" width="{60*k}" height="{60*k}" rx="{12*k}" fill="#ffffff" opacity="0.33" transform="rotate({rnd.randint(0,90)} {px:.0f} {py:.0f})"/>'
        s += f'<circle cx="{x+r*0.25:.0f}" cy="{y-r*0.2:.0f}" r="{16*k}" fill="none" stroke="#ffe6ea" stroke-width="{7*k}"/>'
        s += f'<ellipse cx="{x-r*0.3:.0f}" cy="{y+r*0.35:.0f}" rx="{34*k}" ry="{14*k}" transform="rotate(30 {x-r*0.3:.0f} {y+r*0.35:.0f})" fill="#4e9a3a"/>'
    # hibiscus flower
    fx, fy = cx - 30 * k, cy + 290 * k
    for i in range(5):
        a = i * 72
        s += f'<ellipse cx="{fx}" cy="{fy-40*k}" rx="{26*k}" ry="{50*k}" transform="rotate({a} {fx} {fy})" fill="#c0163d" stroke="#8a0d2b" stroke-width="{2*k}"/>'
    s += f'<circle cx="{fx}" cy="{fy}" r="{12*k}" fill="#f3c04a"/>'
    return s

def tray(cx, cy, k=1, seed=6):
    rnd = random.Random(seed)
    s = f'<g filter="url(#sh)"><rect x="{cx-400*k}" y="{cy-290*k}" width="{800*k}" height="{580*k}" rx="{44*k}" fill="#cfd2d6"/></g><rect x="{cx-372*k}" y="{cy-262*k}" width="{744*k}" height="{524*k}" rx="{30*k}" fill="#e7e9ec" stroke="#b6bac0" stroke-width="{4*k}"/>'
    # jollof half
    s += f'<path d="M{cx-340*k} {cy-232*k} H{cx+10*k} V{cy+232*k} H{cx-340*k}Z" fill="url(#rj)"/>' + dots(rnd, cx - 165 * k, cy, 190 * k, int(300 * k), ["#f58a4b", "#b2331a", "#f7a15f"], 4 * k, 8 * k)
    # fried rice
    s += f'<path d="M{cx+10*k} {cy-232*k} H{cx+340*k} V{cy+20*k} H{cx+10*k}Z" fill="#d9c35e"/>' + dots(rnd, cx + 175 * k, cy - 105 * k, 150 * k, int(180 * k), ["#e9d77c", "#c8b042", "#e48b2f", "#5a9a3a"], 4 * k, 8 * k)
    # plantain + salad
    for i in range(5):
        s += f'<ellipse cx="{cx+60*k+i*56*k}" cy="{cy+120*k}" rx="{38*k}" ry="{22*k}" transform="rotate(-25 {cx+60*k+i*56*k} {cy+120*k})" fill="#e9b13c" stroke="#8a5a14" stroke-width="{3*k}"/>'
    s += f'<path d="M{cx+10*k} {cy+190*k} H{cx+340*k} V{cy+232*k} H{cx+10*k}Z" fill="#f2ecd9"/>' + dots(rnd, cx + 175 * k, cy + 210 * k, 150 * k, 30, ["#e9e2c8", "#9bc65a", "#e28a3a"], 3 * k, 6 * k)
    return s

# ---- dishes -------------------------------------------------------------------------
svg("jollof.svg", 900, 900, jollof(450, 450, 1.0), "#ffd7c4")
svg("egusi.svg", 900, 900, yam(640, 650, 0.85) + egusi(400, 420, 0.95), "#cdebd8")
svg("suya.svg", 900, 900, suya(450, 450, 1.0), "#ffe7a3")
svg("small-chops.svg", 900, 900, smallchops(450, 450, 1.0), "#dcd7ff")
svg("zobo.svg", 900, 900, zobo(450, 440, 1.0), "#ffd3dc")
svg("party-tray.svg", 1200, 900, tray(600, 450, 1.05), "#cfe9ff")

# hero: gingham table with three dishes
def gingham(w, h):
    return ('<pattern id="gp" width="120" height="120" patternUnits="userSpaceOnUse"><rect width="120" height="120" fill="#fff6ee"/><rect width="60" height="120" fill="#f6b6a0" opacity="0.55"/><rect width="120" height="60" fill="#f6b6a0" opacity="0.55"/></pattern>'
            f'<rect width="{w}" height="{h}" fill="url(#gp)"/>')
hero = gingham(1000, 1100) + jollof(380, 360, 0.72, 7) + egusi(640, 790, 0.62, 8).replace("url(#rsoup)", "url(#rsoup)") + yam(850, 640, 0.42) + zobo(200, 860, 0.36, 9)
svg("hero.svg", 1000, 1100, hero, "#fff6ee")

# kitchen / about: big pot of jollof, ladle
pot = f'<g filter="url(#sh)"><circle cx="450" cy="470" r="360" fill="#3c3c42"/></g><circle cx="450" cy="470" r="330" fill="#55555d"/><circle cx="450" cy="470" r="290" fill="#2d2d33"/><circle cx="450" cy="470" r="276" fill="url(#rj)"/>' + dots(random.Random(11), 450, 470, 268, 420, ["#f58a4b", "#b2331a", "#f7a15f", "#d8431d"], 4, 9) + '<rect x="60" y="440" width="70" height="60" rx="14" fill="#2d2d33"/><rect x="770" y="440" width="70" height="60" rx="14" fill="#2d2d33"/><g transform="rotate(-30 520 430)"><rect x="470" y="404" width="320" height="22" rx="11" fill="#c8a06a"/><ellipse cx="450" cy="415" rx="62" ry="40" fill="#bfc3c8" stroke="#8d9299" stroke-width="4"/></g>'
svg("kitchen.svg", 900, 1000, pot, "#e5f2d3")

# gallery variety: cropped close-ups (k > 1 pushes the dish past the frame edge)
svg("gal-1.svg", 900, 1100, jollof(520, 560, 1.5, 21), "#ffcdb8")
svg("gal-2.svg", 1100, 900, suya(560, 470, 1.35, 22), "#ffe08a")
svg("gal-3.svg", 900, 900, smallchops(470, 430, 1.4, 23), "#cfe8ff")
svg("gal-4.svg", 900, 1100, zobo(450, 560, 1.35, 24), "#ffc4d1")
svg("gal-5.svg", 1100, 900, egusi(520, 460, 1.25, 25) + yam(900, 780, 0.9), "#bfe6cf")
svg("gal-6.svg", 900, 900, tray(450, 450, 1.0, 26), "#e3d8ff")
print("kitchen art written")
