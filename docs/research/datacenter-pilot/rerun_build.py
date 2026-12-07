"""Re-run after the 2026 backfill (2026-12-03): append the new rows to datacenter_evidence.csv,
snapshots.csv, archive.csv and snapshots/, and write rerun_triage.csv (a decision for every hit of
rerun_search.sql) and rerun_hits.txt. The 209 rows of the first pass pass through byte for byte.

Inputs:
  rerun_reading.csv  the hand reading of every hit (no LLM): a class code, or drop / repeat with a note
  EXPORT_DIR         read-only D1 exports and stored answers, kept outside the repo because they hold
                     agenda titles that can name private people:
                       hits_all.json  rerun_search.sql (id, g, p, mid, sid, fs, d, ev, title)
                       detail.raw     the kept items' fields (outcome, matter status, meeting body, urls)
                       govs.raw       governments (id, name, state, population)
                       snaps.raw      source_snapshots rows of the stored answers the rows quote
                       stored/<id>.body  each stored answer, read back with
                                      GET /admin/agenda-items/snapshot/:id (no platform request)

Reading codes: M (moratorium; adopted when the item extends, continues or rescinds one, or records a
passing vote on an adopting action, else proposed), MA (moratorium shown adopted or extended), SW
(support for a statewide moratorium; proposed, as dc-0003), RU rules, AO asked_only (a mention,
discussion or residents' request), ND rule_nda, IP in_progress, SE secrecy, PC public_comment.

One row per government and class, the unit of the first pass. A hit becomes a new row only when the
government has no row of that class yet; a proposed moratorium where one is shown adopted, and a mere
mention where the government has a stronger row, are counted as covered. Each new row quotes its
representative item (the decisive or latest appearance); the others are listed in the triage file.

usage: REDACT_FILE=names.txt python3 -I rerun_build.py EXPORT_DIR
REDACT_FILE lists private persons' names (one per line); it is kept outside the repo."""
import collections, csv, hashlib, html, io, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
EXP = sys.argv[1]
NAMES = [n.strip() for n in open(os.environ["REDACT_FILE"], encoding="utf-8") if n.strip()]
ORIGIN = "rerun_2026"
EVIDENCE = os.path.join(HERE, "datacenter_evidence.csv")


def load(name):
    return json.load(open(os.path.join(EXP, name), encoding="utf-8"))[0]["results"] if name.endswith(".raw") else json.load(
        open(os.path.join(EXP, name), encoding="utf-8"))


H = {h["id"]: h for h in load("hits_all.json")}
D = {r["id"]: r for r in load("detail.raw")}
G = {g["id"]: g for g in load("govs.raw")}
SN = {r["id"]: r for r in load("snaps.raw")}
READ = {int(r["agenda_item_id"]): r for r in csv.DictReader(open(os.path.join(HERE, "rerun_reading.csv"), encoding="utf-8"))}
assert set(READ) == set(H), "rerun_reading.csv must decide every hit"

# --- the first pass, unchanged ---------------------------------------------------------------
raw = open(EVIDENCE, encoding="utf-8", newline="").read()
old_lines = [l for l in raw.split("\r\n") if l]
header = old_lines[0]
old_rows = [r for r in csv.DictReader(old_lines) if r["origin"] != ORIGIN]
old_text = "\r\n".join(old_lines[: 1 + len(old_rows)]) + "\r\n"
assert all(r["origin"] != ORIGIN for r in csv.DictReader(old_text.split("\r\n")[:-1]))
have = collections.defaultdict(dict)
for r in old_rows:
    have[r["gov_id"]].setdefault(r["cls"], r["row_id"])

# --- classes ---------------------------------------------------------------------------------
CODE = {"AO": "asked_only", "RU": "rules", "ND": "rule_nda", "IP": "in_progress", "SE": "secrecy",
        "PC": "public_comment", "SW": "moratorium_proposed"}
EXT = re.compile(r"\bextend|\bextension|\bextending|continu|rescind", re.I)
NOTFINAL = re.compile(r"set(ting)? (a )?public hearing|schedul|first reading|introduc|1st read|refer|discussion|"
                      r"presentation|update|draft|request", re.I)
# Read by hand as not shown adopted: Berthoud's recorded action belongs to another item; De Soto's and
# Venice's votes directed staff; De Pere's are plan-commission recommendations; Hernando's "extended"
# and St Peters' "continued" are used in another sense; Grady's "approve or disapprove to continue"
# records no vote.
FORCE_PROPOSED = {670972, 645160, 654209, 654217, 529620, 880635, 640007, 640664, 641220, 641608, 791151}
# A second named project in a government that already has an in_progress row (Meta, El Paso).
FORCE_NEW = {493619, 493621, 493622, 493623}


def item_cls(i):
    code = READ[i]["reading"]
    if code in ("M", "MA"):
        if i in FORCE_PROPOSED:
            return "moratorium_proposed"
        t = H[i]["title"]
        if code == "MA" or EXT.search(t) or (D[i]["outcome"] == "passed" and not NOTFINAL.search(t)):
            return "moratorium_adopted"
        return "moratorium_proposed"
    return CODE.get(code)


kept = [i for i in H if item_cls(i)]
bygov = collections.defaultdict(lambda: collections.defaultdict(list))
for i in kept:
    bygov[H[i]["g"]][item_cls(i)].append(i)

# A moratorium item is a single government's class: if any of its items is adopted, the proposed
# ones are covered by it.
decision = {}
new_rows = []
for g, bycls in bygov.items():
    ex = have.get(g, {})
    allcls = set(ex) | set(bycls)
    for cls, ids in bycls.items():
        reason = None
        if cls in ex and not set(ids) & FORCE_NEW:
            reason = f"repeat: {ex[cls]} already records this government and class"
        elif cls == "moratorium_proposed" and "moratorium_adopted" in allcls:
            reason = "covered: the moratorium is shown adopted" + (f" ({ex['moratorium_adopted']})" if "moratorium_adopted" in ex else " (new row)")
        elif cls == "asked_only" and allcls - {"asked_only"}:
            reason = "covered: the government has a stronger row"
        if reason:
            for i in ids:
                decision[i] = ("repeat", reason)
            continue
        if cls in ex:
            ids = [i for i in ids if i in FORCE_NEW]

        def strength(i):
            good = D[i]["outcome"] == "passed" or (cls == "moratorium_adopted" and bool(EXT.search(H[i]["title"])))
            return (good, H[i]["d"], i)
        key = max(ids, key=strength)
        new_rows.append(dict(g=g, cls=cls, key=key, ids=sorted(ids)))

# --- descriptions (written by the reader) and quotes ----------------------------------------
MA, MP = "Moratorium adopted or extended", "Moratorium on agenda / proposed"
ITEM = {
    287: MP, 1408: MP, 122434: "Council item: pause data-center and large-energy-use approvals and develop urgency ordinances",
    667922: MP, 699357: MP, 614630: "Resolution calling public hearings on a proposed moratorium on high-intensity data processing facilities",
    822785: MP, 910074: "Resolution supporting a statewide moratorium on new large-scale data centers",
    39826: MA, 561981: MA, 726448: MA, 789332: MA, 546301: "Administrative delay (moratorium) on data-center applications, enacted",
    770896: MA, 899836: "Extension of Interim Development Control Overlay District No. 89, 'Data Centers', by nine months",
    225985: "Rescinds the data-center permit pause adopted by Resolution 2026-0429 as a new pause runs to June 2027",
    153479: "Temporary pause on the establishment and development of data centers, passed", 642657: MA,
    816604: MA,
    114310: "Zoning text amendment ZTA 26-01: new data-center use classification, prohibited citywide",
    534009: "Council referral: prohibition on data-center development", 516503: "Discussion of code amendments to prohibit data centers as a land use",
    39938: "Zone text amendment ZTA-26-03 to define and prohibit data centers in all zoning districts",
    72938: "Resolution directing staff to prepare zoning amendments, including a potential countywide ban on new data centers",
    63655: "Draft land use code regulations for data-center facilities", 674061: "Data-center use classification",
    905300: "Ordinance 25-101 (substitute 3): standards for review, siting and operation of data centers (tabled)",
    561837: "Discussion of land development code regulations for data centers",
    722418: "Direction to staff to draft a land development code chapter on data centers",
    792156: "Data Center Ordinance 2026-03", 7355: "Discussion of the county data-center ordinance",
    484352: "Chapter 27 amendment: definition, regulatory guidelines and development standards for data centers",
    792077: "Ordinance 26-01 creating a 'Data Centers' section of the zoning use requirements",
    3477: "Ordinance 15129 amending zoning chapter 156 on data centers and development review",
    843106: "Proposed EU-2 zoning amendments to allow data centers accessory to nuclear power facilities",
    16468: "Zoning text amendments Z-07-26, including data-center use provisions",
    654934: "Data-center zoning text amendment (discussion)",
    21900: "Data-center ordinance: review commission for historical, scenic or cultural significance",
    152304: "Land Development Code amendment on data centers (case 25-LDC-0014)",
    920882: "Resolution supporting an ordinance on siting high-impact development facilities (data centers)",
    68667: "Order for a zoning text amendment prohibiting data centers in all districts",
    225162: "Zoning amendment D-FY26-016: high-intensity data centers",
    704655: "Planning commission review of zoning ordinance provisions on data centers",
    27970: "Data-center regulation framework (update)", 38722: "Zoning text amendment for data centers and intensive uses",
    877109: "Resolution directing review of city code and incentive policies for the impact of data centers",
    879551: "Discussion of code changes to protect residents before any data center",
    129105: "Resolution of guiding principles for regulating data centers and battery storage",
    816406: "Zoning text amendment ZTA-26-05 on data centers", 35190: "Ballot language for Initiated City Measure No. 1 (data center)",
    231975: "Local law amending Town of South Bristol zoning on AI computing facilities and data centers (county planning review)",
    18308: "Zoning code text amendments: definitions and new section 1148.16 on data centers",
    34204: "Development code amendments on data centers",
    541755: "Bill 52 on the data-center use (minutes of introduction)",
    56039: "Ordinance 2026-1203 defining data centers in the zoning text (second reading)",
    220747: "Data center regulations committee", 619132: "Proposed zoning and development regulations including data centers",
    96198: "Zoning text amendments requiring a special use permit for data centers",
    97471: "Joint public hearing on a zoning amendment for data centers",
    493761: "Resolution adopting the city's Data Center Policy Framework",
    551063: "Unified Development Code amendment adding a data-center definition and use",
    84516: "Ordinance amending code chapter 144 on data centers (second and final reading)",
    861599: "Ordinance 3965: zoning amendments on data-center facilities",
    427860: "Proposed data-center zoning ordinance requirements (discussion)",
    850448: "Zoning text amendment Z2026-05-01 for data centers in the industrial district (authorization to advertise)",
    845171: "Ordinance 26-12 amending performance standards for data centers, approved",
    45667: "Town code amendment on data-center definitions and district regulations",
    62336: "Data-center definitions for the municipal code", 754985: "Work session on data-center zoning",
    844724: "Ordinance on the building of data centers", 29268: "Proposed ordinance amendments on data centers",
    81216: "Request to schedule a policy barring city NDAs with stand-alone data centers",
    223573: "Administrative Regulation 2.24 on nondisclosure agreements related to data-center development",
    23020: "Wetlands permit modification for a two-story data center at 234 Riverside Avenue (application #2066)",
    644884: "Presentation of a proposed data center", 765672: "Postponed EIS-need decision for the Archer Datacenters Faribault campus project",
    156695: "Development plan for a 384-foot tower with ground-floor retail and a data center (failed)",
    235625: "Resolution of the Rankin County School District supporting the data center (AVAIO)",
    460218: "Design review and waivers for a proposed data center on 8.99 acres (NV NAP 6, LLC)",
    493623: "Council directed negotiation of a community benefits agreement with Meta Platforms over its data center",
    861730: "Minor plat for the Tecnol Commercial Data Center Addition (approved with conditions)",
    764291: "Closed session on litigation over the Archer Datacenters environmental review",
    787095: "Residents spoke in opposition to the proposed data center near Temple",
}
QUOTE = {  # set where the item's own text names private people or the data-center passage is short
    787095: "Citizens voiced their concerns in opposition to the proposed data center for Temple, Georgia, Carroll County.",
    81687: "UofM Los Alamos Data Center (In Person)",
    699011: "Data Centers : Environmental:",
    819943: "AI Data Centers",
    231664: "expressed that a Google or a data center representative had not engaged with the residents prior to negotiations which were completed in secret.",
    56039: "an ordinance to amend the zoning text of Pigeon Forge by amending Article III (definitions) with the addition of sections 311(a) and 328(a) to define data centers and recreational substance sales. Second Reading.",
    754985: "Data Center Zoning (9:00 a.m. to 11:00 a.m.)",
    23020: "Application for a modification to the building footprint and infrastructure for the development of a 2-story - 8,559 sq. ft. Data Center with associated utility interconnection, landscaping improvements and parking areas",
    493623: "negotiate and draft a Community Benefits Agreement (CBA) between the City of El Paso and Meta Platforms, Inc. ... the additional 300 operational jobs associated with the data center located in Northeast El Paso",
    764291: "Special City Council meeting (closed session) ... litigation strategy related to a pending litigation matter ... Archer Datacenters Environmental Assessment Worksheet (EAW)",
    789332: "Resolution Extending a Moratorium for an Additional One Hundred Days of the Establishment of Acceptance of Applications",
}
DC = re.compile(r"data[\s-]?cent(er|re)|datacent|hyper-?scale", re.I)
EM = re.compile(r"\S+@\S+")
PH = re.compile(r"\(?\d{3}\)?[ .-]\d{3}-\d{4}")
PRIVATE = re.compile(r"on behalf of|property owners?|[Ll]andowners?|Applicant:|Representative:|\(Owner\)|\(Applicant|appeared before")


def strip(s):
    s = re.sub(r"<[^>]+>", " ", s or "")
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def canon(s):
    s = strip(s)
    for a, b in (("’", "'"), ("‘", "'"), ("“", '"'), ("”", '"'), ("–", "-"), ("—", "-"), ("​", ""), ("\xa0", " ")):
        s = s.replace(a, b)
    return re.sub(r"\s+", " ", s).strip().lower()


def norm(s):  # the excerpt files' normalization: lower case, punctuation removed
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", canon(s))).strip()


def window(t):
    t = re.sub(r"\s+", " ", t).strip()
    if len(t) <= 250:
        return t
    m = DC.search(t)
    a = max(0, m.start() - 110)
    b = min(len(t), a + 250)
    s = t[a:b]
    if a > 0:
        s = s.split(" ", 1)[1]
    if b < len(t):
        s = s.rsplit(" ", 1)[0]
    return s


def redact(s):
    for n in NAMES:
        s = re.sub(re.escape(n), "[name removed]", s, flags=re.I)
    return s


def all_strings(sid):
    body = open(os.path.join(EXP, "stored", f"{sid}.body"), encoding="utf-8", newline="").read()
    raw_bytes = body.encode("utf-8")
    if not body.lstrip().startswith(("[", "{")):
        return body, raw_bytes, "html"
    out, stack = [], [json.loads(body)]
    while stack:
        n = stack.pop()
        if isinstance(n, dict):
            stack.extend(n.values())
        elif isinstance(n, list):
            stack.extend(n)
        elif isinstance(n, str):
            out.append(n)
    return " | ".join(out), raw_bytes, "json"


def evidence_url(i):
    h, d = H[i], D[i]
    host = re.match(r"https://([^/]+)/", d["su"]).group(1)
    if h["p"] == "civicclerk":
        return f"https://{host.split('.')[0]}.portal.civicclerk.com/event/{h['ev']}/files"
    if h["p"] == "escribe":
        return f"https://{host}/Meeting.aspx?Id={h['ev']}&Agenda=Agenda&lang=English"
    tenant = re.match(r"https://webapi\.legistar\.com/v1/([^/]+)/", d["su"]).group(1)
    if h["mid"]:
        return f"https://{tenant}.legistar.com/gateway.aspx?M=L&ID={h['mid']}"
    return d["du"] or d["su"]


# --- build ------------------------------------------------------------------------------------
new_rows.sort(key=lambda r: (G[r["g"]]["state"], G[r["g"]]["name"], H[r["key"]]["d"], r["key"]))
first = len(old_rows) + 1
fields = header.split(",")
out, snap_rows, excerpts, used = [], {}, {}, {}
for n, r in enumerate(new_rows, first):
    i = r["key"]
    h, d, g = H[i], D[i], G[r["g"]]
    hay, body, method = all_strings(h["sid"])
    sha = hashlib.sha256(body).hexdigest()
    assert sha == SN[h["sid"]]["sha256"] == d["sha256"], f"stored answer {h['sid']} differs from source_snapshots"
    quote = QUOTE.get(i) or window(strip(h["title"]))
    for part in quote.split(" ... "):
        if canon(part) not in canon(hay):
            raise SystemExit(f"quote not found in stored answer {h['sid']} for item {i}: {part[:80]}")
    quote = EM.sub("", PH.sub("", quote))
    if PRIVATE.search(quote):
        raise SystemExit(f"private-person marker in quote for item {i}")
    qc = "exact_snapshot"
    if redact(quote) != quote:
        quote, qc = redact(quote), "exact_snapshot_redacted"
    key16 = sha[:16]
    row_id = f"dc-{n:04d}"
    out.append(dict(row_id=row_id, state=g["state"], government=g["name"], population=g["population"], gov_id=g["id"],
                    platform=h["p"], cls=r["cls"], item=redact(ITEM[i] if i in ITEM else {
                        "asked_only": "Data centers discussed or raised (no action on a rule)",
                        "rules": "Data-center zoning rules", "moratorium_adopted": MA, "moratorium_proposed": MP}[r["cls"]]),
                    date=h["d"], record_status=(d["ms"] or "") if h["p"] == "legistar" else "",
                    evidence=evidence_url(i), source_file=d["su"], quote=quote, origin=ORIGIN, snapshot_url=d["su"],
                    snapshot_id=key16, snapshot_sha256=sha, snapshot_excerpt=f"snapshots/{key16}.txt", quote_check=qc))
    for x in r["ids"]:
        used[x] = row_id
    sn = SN[h["sid"]]
    snap_rows[key16] = dict(snapshot_id=key16, source_file=d["su"], sha256=sha, bytes=len(body),
                            fetched_at=sn["fetched_at"][:19] + "Z", text_method=method, d1=sn)
    # Only the quoted passage: the text around it in an agenda answer can name private people
    # (speakers, applicants), so the excerpt keeps the quote and nothing else.
    excerpts.setdefault(key16, []).extend(norm(p) for p in quote.split(" ... "))

# evidence: first pass byte for byte, then the new rows
s = io.StringIO()
w = csv.DictWriter(s, fieldnames=fields, lineterminator="\r\n")
w.writerows(out)
open(EVIDENCE, "w", encoding="utf-8", newline="").write(old_text + s.getvalue())

# snapshots.csv and archive.csv: drop earlier re-run rows, append these
def rewrite(path, rows, cols, is_new):
    text = open(path, encoding="utf-8", newline="").read()
    nl = "\r\n" if "\r\n" in text else "\n"  # keep each file's own line ending
    keep = [l for l in text.split(nl) if l and not is_new(l)]
    s = io.StringIO()
    csv.DictWriter(s, fieldnames=cols, lineterminator=nl, extrasaction="ignore").writerows(rows)
    open(path, "w", encoding="utf-8", newline="").write(nl.join(keep) + nl + s.getvalue())


NOTE = "rerun 2026-12-03: stored platform answer (agenda items), read back via /admin/agenda-items/snapshot"
rewrite(os.path.join(HERE, "snapshots.csv"), sorted(snap_rows.values(), key=lambda x: x["snapshot_id"]),
        ["snapshot_id", "source_file", "sha256", "bytes", "fetched_at", "text_method"],
        lambda l: l.split(",")[0] in snap_rows)
arch = [dict(snapshot_id=k, outcome="match", fetched_sha256=v["sha256"], fetched_bytes=v["bytes"],
             fetched_at=v["fetched_at"], r2_key=v["d1"]["r2_key"], snapshot_row=v["d1"]["id"], note=NOTE)
        for k, v in sorted(snap_rows.items())]
rewrite(os.path.join(HERE, "archive.csv"), arch,
        ["snapshot_id", "outcome", "fetched_sha256", "fetched_bytes", "fetched_at", "r2_key", "snapshot_row", "note"],
        lambda l: NOTE in l)
for k, parts in excerpts.items():
    v = snap_rows[k]
    open(os.path.join(HERE, "snapshots", f"{k}.txt"), "w", encoding="utf-8").write(
        f"source_file: {v['source_file']}\nsha256: {v['sha256']}\nbytes: {v['bytes']}\nfetched_at: {v['fetched_at']}\n"
        f"text_method: {v['text_method']}\nsource_snapshots id: {v['d1']['id']}\n"
        "(normalized text: lower case, punctuation removed; the quoted passage only)\n\n---\n"
        + "\n...\n".join(parts) + "\n")

# triage: one decision per hit
with open(os.path.join(HERE, "rerun_triage.csv"), "w", encoding="utf-8", newline="") as f:
    tw = csv.writer(f, lineterminator="\n")
    tw.writerow(["agenda_item_id", "decision", "row_id_or_reason"])
    for i in sorted(H):
        rd = READ[i]
        if i in used:
            tw.writerow([i, "kept", used[i]])
        elif i in decision:
            tw.writerow([i, *decision[i]])
        elif rd["reading"] in ("drop", "repeat"):
            tw.writerow([i, "dropped" if rd["reading"] == "drop" else "repeat", rd["note"]])
        else:
            raise SystemExit(f"no decision for {i}")
open(os.path.join(HERE, "rerun_hits.txt"), "w").write("\n".join(str(i) for i in sorted(H)) + "\n")
print(f"first pass rows {len(old_rows)} (unchanged), new rows {len(out)}, items in new rows {len(used)}, "
      f"stored answers {len(snap_rows)}")
