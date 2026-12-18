#!/usr/bin/env python3
"""Generates the SVG artwork for the adebayo-fashion showcase (fabric swatches and garment cut-outs).
Deterministic. Usage: python3 scripts/gen-showcase-art-fashion.py"""
import math, os, random

OUT = os.path.join(os.path.dirname(__file__), "..", "public", "assets", "adebayo-fashion")
os.makedirs(OUT, exist_ok=True)

def write(name, w, h, defs, body):
    with open(os.path.join(OUT, name), "w") as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" preserveAspectRatio="xMidYMid slice"><defs>{defs}</defs>{body}</svg>')

# ---- fabrics: each returns (defs, fill_rect_markup(w,h)) --------------------------------
def adire(w, h, base="#1e2b57", light="#e9e6dc", seed=3):
    rnd = random.Random(seed)
    s = ""
    step = 170
    for row, y in enumerate(range(-20, h + step, step)):
        for x in range(-20 + (step // 2 if row % 2 else 0), w + step, step):
            cx, cy = x + rnd.randint(-10, 10), y + rnd.randint(-10, 10)
            for i, r in enumerate([66, 52, 38, 24, 11]):
                col = light if i % 2 == 0 else base
                s += f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{col}" opacity="{0.92 if i%2==0 else 1}"/>'
            for a in range(8):
                ang = a * math.pi / 4 + rnd.random() * 0.2
                s += f'<circle cx="{cx+math.cos(ang)*84:.0f}" cy="{cy+math.sin(ang)*84:.0f}" r="7" fill="{light}" opacity="0.85"/>'
    defs = '<filter id="wob" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves="2" seed="4"/><feDisplacementMap in="SourceGraphic" scale="14"/></filter>'
    return defs, f'<rect width="{w}" height="{h}" fill="{base}"/><g filter="url(#wob)">{s}</g>'

def ankara(w, h, cols=("#e8892b", "#1f7a7a", "#16213e", "#f4e6c8"), seed=1):
    s = f'<rect width="{w}" height="{h}" fill="{cols[3]}"/>'
    r = 70
    for row in range(-1, int(h / r) + 2):
        for col in range(-1, int(w / (2 * r)) + 2):
            x = col * 2 * r + (r if row % 2 else 0)
            y = row * r
            for i, c in enumerate([cols[2], cols[0], cols[1], cols[3], cols[0]]):
                s += f'<circle cx="{x}" cy="{y}" r="{r - i*13}" fill="{c}"/>'
    return "", s

def asooke(w, h):
    stripes = [("#6b1f2a", 70), ("#c9a24a", 10), ("#6b1f2a", 40), ("#1e2b57", 24), ("#c9a24a", 6), ("#1e2b57", 24), ("#6b1f2a", 40), ("#c9a24a", 10)]
    s, x = "", 0
    while x < w:
        for c, sw in stripes:
            s += f'<rect x="{x}" width="{sw}" height="{h}" fill="{c}"/>'
            x += sw
    weft = '<pattern id="weft" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="3" fill="#ffffff" opacity="0.07"/></pattern>'
    return weft, f'{s}<rect width="{w}" height="{h}" fill="url(#weft)"/>'

def pinstripe(w, h):
    d = '<pattern id="pin" width="18" height="10" patternUnits="userSpaceOnUse"><rect width="18" height="10" fill="#2c2e33"/><rect width="1.6" height="10" fill="#8f939b" opacity="0.7"/></pattern><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 .18 0"/></filter>'
    return d, f'<rect width="{w}" height="{h}" fill="url(#pin)"/><rect width="{w}" height="{h}" filter="url(#grain)"/>'

def linen(w, h):
    d = '<pattern id="weave" width="5" height="5" patternUnits="userSpaceOnUse"><rect width="5" height="5" fill="#d8c9a8"/><path d="M0 0H5M0 2.5H5" stroke="#bfae88" stroke-width="0.7" opacity="0.7"/><path d="M0 0V5M2.5 0V5" stroke="#efe3c6" stroke-width="0.5" opacity="0.7"/></pattern><filter id="slub"><feTurbulence type="fractalNoise" baseFrequency="0.01 0.35" numOctaves="2" seed="2"/><feColorMatrix values="0 0 0 0 .3  0 0 0 0 .25  0 0 0 0 .15  0 0 0 .22 0"/></filter>'
    return d, f'<rect width="{w}" height="{h}" fill="url(#weave)"/><rect width="{w}" height="{h}" filter="url(#slub)"/>'

def brocade(w, h):
    d = '<pattern id="bro" width="54" height="54" patternUnits="userSpaceOnUse"><rect width="54" height="54" fill="#0f5b4a"/><path d="M27 2 L52 27 L27 52 L2 27Z" fill="none" stroke="#2f8f77" stroke-width="2"/><path d="M27 14 L40 27 L27 40 L14 27Z" fill="#14705b" stroke="#6fc4a8" stroke-width="1"/><circle cx="27" cy="27" r="3" fill="#d9c38a"/><circle cx="0" cy="0" r="3" fill="#d9c38a"/><circle cx="54" cy="0" r="3" fill="#d9c38a"/><circle cx="0" cy="54" r="3" fill="#d9c38a"/><circle cx="54" cy="54" r="3" fill="#d9c38a"/></pattern>'
    return d, f'<rect width="{w}" height="{h}" fill="url(#bro)"/>'

FABRICS = {"adire": adire, "ankara": ankara, "asooke": asooke, "pin": pinstripe, "linen": linen, "brocade": brocade}

# ---- garment flats -----------------------------------------------------------------
GARMENTS = {
    "agbada": ("M330 178 Q400 222 470 178 L650 252 L772 650 L648 706 L604 476 L596 910 L204 910 L196 476 L152 706 L28 650 L150 252 Z",
               '<path d="M338 184 Q400 232 462 184" fill="none" stroke="#c9a24a" stroke-width="5"/><path d="M400 222 V910" stroke="#00000022" stroke-width="3"/><path d="M360 200 Q400 250 440 200" fill="none" stroke="#c9a24a" stroke-width="2" stroke-dasharray="4 6"/>'),
    "jacket": ("M300 170 Q400 206 500 170 L632 214 L700 708 L606 716 L594 340 L588 910 L212 910 L206 340 L194 716 L100 708 L168 214 Z",
               '<path d="M400 206 L470 330 L400 360 Z" fill="#00000026"/><path d="M400 206 L330 330 L400 360 Z" fill="#ffffff1a"/><path d="M400 360 V910" stroke="#00000033" stroke-width="3"/><circle cx="420" cy="470" r="9" fill="#0d0e10"/><circle cx="420" cy="580" r="9" fill="#0d0e10"/><circle cx="420" cy="690" r="9" fill="#0d0e10"/>'),
    "gown": ("M334 176 L466 176 L504 330 L486 428 L650 952 L150 952 L314 428 L296 330 Z",
             '<path d="M334 176 L486 428" stroke="#00000030" stroke-width="3"/><path d="M466 176 L314 428" stroke="#ffffff22" stroke-width="3"/><path d="M296 440 H504" stroke="#00000028" stroke-width="3"/>'),
    "shirt": ("M322 168 L400 218 L478 168 L640 250 L706 484 L612 506 L592 404 L582 910 L218 910 L208 404 L188 506 L94 484 L160 250 Z",
              '<path d="M322 168 L400 250 L400 218 Z" fill="#ffffff44"/><path d="M478 168 L400 250 L400 218 Z" fill="#00000022"/><path d="M400 250 V910" stroke="#00000030" stroke-width="3"/><circle cx="412" cy="330" r="6" fill="#0d0e1055"/><circle cx="412" cy="430" r="6" fill="#0d0e1055"/><circle cx="412" cy="530" r="6" fill="#0d0e1055"/>'),
    "kaftan": ("M328 170 Q400 208 472 170 L764 304 L742 468 L606 414 L618 958 L182 958 L194 414 L58 468 L36 304 Z",
               '<path d="M336 176 Q400 226 464 176 L464 330 Q400 372 336 330 Z" fill="#00000024" stroke="#d9c38a" stroke-width="3"/><path d="M400 372 V958" stroke="#d9c38a" stroke-width="2" stroke-dasharray="3 7"/>'),
}

def garment(name, g, fabric, bg, w=800, h=1066):
    path, detail = GARMENTS[g]
    fd, fb = FABRICS[fabric](w, h)
    body = (f'<rect width="{w}" height="{h}" fill="{bg}"/>'
            f'<ellipse cx="400" cy="1000" rx="270" ry="22" fill="#000" opacity="0.14"/>'
            f'<clipPath id="cut"><path d="{path}"/></clipPath>'
            f'<g clip-path="url(#cut)">{fb}</g>'
            f'<path d="{path}" fill="none" stroke="#00000026" stroke-width="2"/>{detail}')
    write(name, w, h, fd, body)

garment("agbada.svg", "agbada", "adire", "#e4e2dc")
garment("senator.svg", "jacket", "pin", "#d9dbe0")
garment("gown.svg", "gown", "ankara", "#efe3d3")
garment("shirt.svg", "shirt", "linen", "#dfe3e0")
garment("kaftan.svg", "kaftan", "brocade", "#e6e1d6")

# gele and fila: wrapped headtie (layered rotated rounded bands) + cap
def gele():
    w, h = 800, 1066
    fd, fb = asooke(w, h)
    parts = ""
    for i, (rot, rx, ry, cy) in enumerate([(-8, 250, 120, 470), (10, 230, 110, 400), (-14, 200, 100, 330), (6, 150, 90, 270)]):
        parts += f'<g transform="rotate({rot} 400 {cy})"><ellipse cx="400" cy="{cy}" rx="{rx}" ry="{ry}"/></g>'
    clip = f'<clipPath id="g1">{parts}</clipPath><clipPath id="g2"><path d="M250 640 Q400 560 550 640 L570 800 Q400 840 230 800 Z"/></clipPath>'
    fd2, fb2 = adire(w, h, "#1e2b57", "#e9e6dc", 9)
    body = (f'<rect width="{w}" height="{h}" fill="#e6e1d6"/><ellipse cx="400" cy="1000" rx="250" ry="20" fill="#000" opacity="0.14"/>'
            f'<g clip-path="url(#g2)">{fb2.replace("url(#wob)","url(#wob)")}</g><g clip-path="url(#g1)">{fb}</g>'
            f'<g fill="none" stroke="#00000030" stroke-width="2">{parts}</g>')
    write("gele.svg", w, h, fd + fd2 + clip, body)
gele()

# hero: stack of cloths on a cutting table
def hero():
    w, h = 1000, 1300
    defs, bodies = "", ""
    layers = [("adire", -6, 120, 760, 560, 560), ("ankara", 4, 260, 520, 640, 420), ("asooke", -3, 380, 280, 600, 360), ("pin", 5, 140, 120, 520, 300)]
    for i, (f, rot, x, y, ww, hh) in enumerate(layers):
        fd, fb = FABRICS[f](ww, hh)
        fd = fd.replace('id="', f'id="L{i}')
        fb = fb.replace('url(#', f'url(#L{i}')
        defs += fd
        bodies += (f'<g transform="translate({x} {y}) rotate({rot} {ww/2} {hh/2})"><rect x="6" y="14" width="{ww}" height="{hh}" fill="#000" opacity="0.16"/>'
                   f'<svg width="{ww}" height="{hh}" viewBox="0 0 {ww} {hh}">{fb}</svg><rect width="{ww}" height="{hh}" fill="none" stroke="#00000022"/></g>')
    # tape measure
    tape = '<g transform="translate(60 1130) rotate(-3)"><rect width="880" height="46" fill="#e8c95a"/>' + "".join(f'<rect x="{i*11}" y="0" width="1.5" height="{22 if i%5==0 else 12}" fill="#2a2a2a"/>' for i in range(80)) + '<rect y="0" width="880" height="46" fill="none" stroke="#00000030"/></g>'
    body = f'<rect width="{w}" height="{h}" fill="#e1ddd2"/>{bodies}{tape}'
    write("hero.svg", w, h, defs, body)
hero()

# studio: top-down cutting table with pattern paper, chalk marks, shears
def studio():
    w, h = 900, 1200
    body = f'<rect width="{w}" height="{h}" fill="#cdbf9f"/>'
    for i in range(0, h, 40):
        body += f'<path d="M0 {i} H{w}" stroke="#00000010"/>'
    body += '<g transform="translate(110 150) rotate(-4)"><path d="M0 0 H600 V820 H0Z" fill="#f2efe6"/><path d="M60 80 Q300 20 520 120 L480 420 Q300 480 90 400Z" fill="none" stroke="#1e2b57" stroke-width="3" stroke-dasharray="14 9"/><path d="M80 520 L520 540 L500 760 L100 740Z" fill="none" stroke="#9c6b14" stroke-width="3" stroke-dasharray="14 9"/><path d="M300 90 V440" stroke="#1e2b5788" stroke-width="2"/></g>'
    body += '<g transform="translate(560 720) rotate(-32)"><circle cx="0" cy="130" r="42" fill="none" stroke="#15171c" stroke-width="16"/><circle cx="90" cy="130" r="42" fill="none" stroke="#15171c" stroke-width="16"/><path d="M20 100 L-30 -330 L10 -330 L60 100 Z" fill="#c9ced6" stroke="#6a7078"/><path d="M70 100 L120 -330 L80 -330 L40 100 Z" fill="#aeb4bd" stroke="#6a7078"/></g>'
    body += '<path d="M60 1080 C260 1000 420 1160 640 1060 S840 1100 860 1040" fill="none" stroke="#e8c95a" stroke-width="40"/>'
    body += '<rect x="720" y="880" width="90" height="26" rx="3" transform="rotate(20 760 890)" fill="#f5f2ea" stroke="#00000030"/>'
    write("studio.svg", w, h, "", body)
studio()

# bespoke: rolls of cloth seen from above
def rolls():
    w, h = 1400, 1000
    defs, body = "", f'<rect width="{w}" height="{h}" fill="#e3e0d8"/>'
    cfg = [("adire", 300, 320, 220), ("ankara", 760, 300, 190), ("asooke", 1130, 340, 180), ("brocade", 480, 720, 200), ("pin", 950, 730, 210)]
    for i, (f, cx, cy, r) in enumerate(cfg):
        fd, fb = FABRICS[f](int(2 * r), int(2 * r))
        fd = fd.replace('id="', f'id="R{i}'); fb = fb.replace("url(#", f"url(#R{i}")
        defs += fd + f'<clipPath id="rc{i}"><circle cx="{r}" cy="{r}" r="{r}"/></clipPath>'
        body += f'<ellipse cx="{cx+10}" cy="{cy+22}" rx="{r}" ry="{r}" fill="#000" opacity="0.14"/><g transform="translate({cx-r} {cy-r})"><g clip-path="url(#rc{i})">{fb}</g>'
        for k in range(1, 7):
            body += f'<circle cx="{r}" cy="{r}" r="{r - k*r/7.5:.0f}" fill="none" stroke="#00000024" stroke-width="2"/>'
        body += f'<circle cx="{r}" cy="{r}" r="{r*0.16:.0f}" fill="#e6dcc3" stroke="#00000040"/><circle cx="{r}" cy="{r}" r="{r*0.07:.0f}" fill="#15171c"/></g>'
    write("rolls.svg", w, h, defs, body)
rolls()
print("fashion art written")
