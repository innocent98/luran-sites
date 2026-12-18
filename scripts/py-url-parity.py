"""Proves the exported URL regexes behave the same in Python's `re` as in JavaScript.

Reads schema/site-spec.schema.json (the artifact the backend vendors) and the corpus, and checks
every URL attack / accepted URL against the schema `pattern` using re.search (what the
`jsonschema` package does). Exit 1 on any disagreement. Run: python3 scripts/py-url-parity.py
"""
import json, re, sys, pathlib

root = pathlib.Path(__file__).resolve().parent.parent
schema = json.loads((root / "schema" / "site-spec.schema.json").read_text())
url_pat = schema["properties"]["headerCta"]["properties"]["action"]["oneOf"][0]["properties"]["href"]["pattern"]
img_pat = schema["properties"]["meta"]["properties"]["logo"]["properties"]["src"]["pattern"]

def at(doc, path):
    cur = doc
    for k in path.split("."):
        cur = cur[int(k)] if isinstance(cur, list) else cur[k]
    return cur

bad, checked = [], 0
corpus = root / "fixtures" / "contract"
for f in sorted((corpus / "invalid").glob("*.json")):
    case = json.loads(f.read_text())
    for e in case["expectedErrors"]:
        if e["code"] in ("unsafe_url", "unsafe_image_src"):
            value = at(case["spec"], e["path"])
            pat = url_pat if e["code"] == "unsafe_url" else img_pat
            checked += 1
            if re.search(pat, value):
                bad.append(f"{f.name}: Python ACCEPTED {value!r}")

accepted = json.loads((corpus / "valid" / "urls-accepted.json").read_text())["spec"]
values = [s["url"] for s in accepted["contact"]["social"]]
values += [accepted["pages"][0]["sections"][0]["secondaryCta"]["action"]["href"], accepted["pages"][1]["sections"][1]["cta"]["action"]["href"], accepted["pages"][1]["sections"][1]["secondaryCta"]["action"]["href"]]
values += ["#contact", "/shop", "/shop?x=1#y", "https://example.com", "mailto:a@b.co", "tel:+2348100000001"]
for v in values:
    checked += 1
    if not re.search(url_pat, v):
        bad.append(f"Python REJECTED valid URL {v!r}")
for v in ["https://example.com/a.jpg", "/assets/a.svg", "HTTPS://example.com/a.jpg"]:
    checked += 1
    if not re.search(img_pat, v):
        bad.append(f"Python REJECTED valid image {v!r}")

print(f"checked {checked} URL values with Python {sys.version.split()[0]}")
if bad:
    print("\n".join(bad))
    sys.exit(1)
print("python re agrees with the JavaScript rules")
