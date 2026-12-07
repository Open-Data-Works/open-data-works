"""Remove the names of people from lawsuit captions in quotes ("Jane Doe v. City of X" ->
"[name removed] v. City of X"). Governments, agencies and companies stay; a role word before a
name stays ("Detective [name removed]"). Used by build.py; `python3 -I captions.py` applies it to
evidence.csv and SUMMARY.md in place (idempotent)."""
import csv, re, sys
from pathlib import Path

ENTITY = re.compile(r"\b(City|County|State|Commonwealth|Board|Commissioners?|Department|Dept|Authority|"
                    r"Trust|District|Office|Sheriff'?s?|Police|Inc|LLC|L\.L\.C|LP|L\.P|Corp|Company|Co\.|Pharma|"
                    r"University|School|Town|Village|Township|United States|Government|Agency|Jail|"
                    r"Hospital|Association|Group|Bank|Insurance|AmerisourceBergen|Purdue|Cardinal|McKesson|"
                    r"Teva|Allergan|Walgreens|CVS|Walmart|Kroger|Janssen|Johnson & Johnson|Denver)\b")
ROLE = re.compile(r"^(?:the\s+)?(Detective|Officer|Deputy|Sergeant|Sgt\.?|Lieutenant|Lt\.?|Captain|Capt\.?|"
                  r"Chief|Corporal|Cpl\.?|Trooper|Agent|Sheriff)\s+", re.I)
# A party: capitalized words, initials, '&'/'and' joins. Left side ends at ' v.'; right side ends
# before ', which', ', et al', ' which', ' filed', ' in the', ' -', '(', ';', ', Case' or end.
LEFT = re.compile(r"((?:Estate of\s+)?(?:[A-Z][\w'’.-]*\.?|and|&)(?:[ ,]+(?:[A-Z][\w'’.-]*\.?|and|&|et al\.?))*)(,?\s+vs?\.?\s+)")
RIGHT_END = re.compile(r",? (?:which|et al|filed|in the|Case|Civil|No\.|-)|[(;:]|,\s|$")

def scrub_party(p):
    p = p.strip()
    tail = re.search(r",?\s+et al\.?$", p)
    if tail:
        return scrub_party(p[:tail.start()]) + tail.group(0)
    if not p or ENTITY.search(p) or "[name removed]" in p:
        return p
    pre = "Estate of " if p.startswith("Estate of ") else ""
    body = p[len(pre):]
    m = ROLE.match(body)
    return pre + (m.group(0) if m else "") + "[name removed]"

def scrub_right(seg):
    parts = re.split(r"(\s+and\s+|\s*&\s*|,\s+)", seg)
    return "".join(x if re.fullmatch(r"\s+and\s+|\s*&\s*|,\s+", x) else scrub_party(x) for x in parts)

REP = re.compile(r"\b[A-Z][\w'’.-]+(?: [A-Z][\w'’.-]*\.?){1,3}(?=,? as (?:the )?(?:Personal Representative|"
                 r"Next Friend|Administrat|Guardian|Parent|Special Administrator|Executor))")

NAME = r"(?!\[)[A-Z][\w'’.-]*\.?(?: [A-Z][\w'’.-]*\.?){0,3}"
NAMES = NAME + r"(?:,? (?:and|&) " + NAME + r")*"
# Other places a claimant or payee is named: "made payable to NAME and FIRM", "f/b/o NAMES",
# "Claims Made by NAME Against", "in the case of NAME, Case", "Estate of NAME".
CONTEXT = [re.compile(r"(?<=made payable to )(" + NAME + r")(?= and | & (?![\w.]+,? (?:P\.C\.|PC\b|LLC\b|PLLC\b|LLP\b|Law\b)))"),
           re.compile(r"(?<=f/b/[oa] )(" + NAMES + r")"),
           re.compile(r"(?<=c/o )(" + NAME + r")"),
           re.compile(r"(?<=on behalf of )(" + NAME + r")"),
           re.compile(r"(?<=Claims Made by )(" + NAME + r")(?= Against)"),
           re.compile(r"(?<=in the case of )(" + NAME + r")(?=, Case)"),
           re.compile(r"(?<=Estate of )(" + NAME + r")"),
           re.compile(r"(?<=SETTLEMENT RESOLUTION – )([A-Z][A-Z .'-]+?)(?= - \$)")]

def _sub(m):
    return m.group(1) if ENTITY.search(m.group(1)) else "[name removed]"

def redact_captions(s):
    s = REP.sub("[name removed]", s)
    s = _captions(s)
    for rx in CONTEXT:
        s = rx.sub(_sub, s)
    return s

def _captions(s):
    out, pos = [], 0
    for m in LEFT.finditer(s):
        left = m.group(1)
        # trim leading lead-in words that belong to the sentence, not the party
        words = left.split()
        # the party starts after the last lower-case word or known lead-in
        k = 0
        for i, w in enumerate(words):
            if w in ("Captioned", "Claims", "Case", "Settlement", "Litigation", "Matter", "Lawsuit", "In", "For", "Of"):
                k = i + 1
        party = " ".join(words[k:])
        prefix = " ".join(words[:k])
        start = m.start(1)
        out.append(s[pos:start])
        out.append((prefix + " " if prefix else "") + scrub_party(party) + m.group(2))
        rest = s[m.end():]
        e = RIGHT_END.search(rest)
        out.append(scrub_right(rest[:e.start()]))
        pos = m.end() + e.start()
    out.append(s[pos:])
    return "".join(out)

if __name__ == "__main__":
    here = Path(__file__).parent
    rows = list(csv.DictReader(open(here / "evidence.csv")))
    n = 0
    for r in rows:
        new = redact_captions(r["quote"])
        n += new != r["quote"]
        r["quote"] = new
    with open(here / "evidence.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    print(n, "quotes changed")
