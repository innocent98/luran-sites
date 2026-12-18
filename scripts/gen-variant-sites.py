"""Writes sites/variants-<style>.json: every section type x every variant x all four tones, in each style family,
with local placeholder art. Used by the G2 evidence run (axe + screenshots on every variant). Run: python3 scripts/gen-variant-sites.py"""
import json, pathlib, re
root = pathlib.Path(__file__).resolve().parent.parent
base = json.loads((root / "fixtures/contract/valid/all-blocks-and-variants.json").read_text())
base = base.get("spec", base)
ART = ["/assets/danfo-strength/class-strength.svg", "/assets/danfo-strength/class-conditioning.svg", "/assets/danfo-strength/class-mobility.svg"]
n = 0
def fix(o):
    global n
    if isinstance(o, dict):
        if set(o) >= {"src", "alt"}:
            o["src"] = ART[n % 3]; o["alt"] = "Illustration: " + ["weight plates", "kettlebells", "target rings"][n % 3]; n += 1
        for v in o.values(): fix(v)
    elif isinstance(o, list):
        for v in o: fix(v)
for style, fonts in (("atelier", "editorial-serif"), ("pulse", "bold-grotesk"), ("bloom", "friendly-rounded"), ("slate", "tech-mono")):
    s = json.loads(json.dumps(base)); n = 0
    s["slug"] = f"variants-{style}"; s["theme"]["style"] = style; s["theme"]["fonts"] = fonts
    s["meta"]["name"] = f"Variants ({style})"
    fix(s)
    (root / f"sites/variants-{style}.json").write_text(json.dumps(s, indent=2, ensure_ascii=False) + "\n")
print("ok")
