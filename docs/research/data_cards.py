"""Write one DATA_CARD.md per topic pilot from that pilot's evidence file.

Every number on a card is computed here from the pilot's canonical evidence CSV. The prose
around the numbers (what the pilot covers, its blind spots, its update plan) is written below
per pilot and must not carry figures of its own. Story leads quote fields of named rows only.

Run from the repo root, then format:

    python3 -I docs/research/data_cards.py
    pnpm exec prettier --write "docs/research/*-pilot/DATA_CARD.md"
"""

import csv
import os
from collections import Counter, defaultdict

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)))
TODAY = "2026-12-03"
RECEIPT = "/receipts/evidence/"
# Pilots whose rows the receipt pages load: the keys of PILOT_EVIDENCE_FILES in
# projects/gap-map/core/src/trust-evidence.ts, with "_" read as "-".
RECEIPT_PILOTS = {
    "datacenter",
    "tax-incentives",
    "surveillance-tech",
    "opioid-settlements",
    "energy-siting",
    "immigration-enforcement",
    "police-settlements",
    "local-ai",
    "no-bid-contracts",
    "housing-zoning",
}

PILOTS = {
    "datacenter": {
        "title": "Data centers in local government records",
        "file": "datacenter_evidence.csv",
        "covers": (
            "Local government actions on data centers: moratoria proposed or adopted, zoning "
            "rules, named projects (approved, rejected, withdrawn or in progress), and secrecy "
            "signals such as code names, closed sessions and NDAs. Each row is one agenda, "
            "minutes or Legistar item."
        ),
        "group": ("cls", "Kind of action", {
            "moratorium_proposed": "Moratorium on the agenda or proposed",
            "rules": "Zoning or siting rules",
            "moratorium_adopted": "Moratorium adopted or extended",
            "in_progress": "Named project, still in progress",
            "asked_only": "Discussed or mentioned, no action on a rule",
            "approved": "Named project approved",
            "secrecy": "Secrecy signal (code name, closed session)",
            "rule_nda": "Rule on NDAs",
            "withdrawn": "Named project withdrawn",
            "public_comment": "Public comment",
            "rejected": "Named project rejected",
        }),
        "blind": [
            "Only meeting portals on Legistar and CivicClerk were searched, plus eScribe through "
            "the 2026 meeting index in the re-run. Smaller towns, AgendaCenter and self-hosted "
            "sites are missing, so the file leans to larger places.",
            "Deals named only by a company or a code name are found only when that name is on "
            "our list (`company_names.csv`).",
            "CivicClerk search returns a capped number of hits per term, so busy portals are cut "
            "off.",
            "An item on an agenda may not have been adopted; minutes were not read for every item.",
            "Residents' comments and requests are left out.",
        ],
        "update": (
            "The README proposes a weekly run over the API governments as an alert feed of new "
            "data-center items. Not scheduled yet; today the file changes only when the pilot is "
            "re-run by hand."
        ),
        "leads": [
            ("dc-0065", "{government}, {state}, {date}: {item}. The record reads: \"{quote}\""),
            ("dc-0172", "{government}, {state}, {date}: {item}. Record status: {record_status}."),
            ("dc-0155", "{government}, {state}, {date}: {item}."),
        ],
    },
    "energy-siting": {
        "title": "Local energy siting actions",
        "file": "evidence.csv",
        "covers": (
            "Local actions on siting utility-scale solar, wind, battery storage, transmission "
            "lines, substations, gas generation and pipelines: permits, zoning rules, moratoria, "
            "extensions, denials, and resolutions for or against a project."
        ),
        "group": ("tech", "Technology", {
            "solar": "Solar",
            "bess": "Battery storage (BESS)",
            "mixed": "Mixed (e.g. solar + storage)",
            "transmission": "Transmission lines",
            "substation": "Substations",
            "generation": "Other generation",
            "wind": "Wind",
            "pipeline": "Pipelines",
            "gas": "Gas generation",
        }),
        "blind": [
            "Agenda titles only; a siting action whose title does not name the technology is "
            "missed.",
            "All three platforms cover 2026 after the backfill re-run, but coverage differs by "
            "state, so states cannot be compared as rates.",
            "Rows added by the re-run were checked against the stored platform answers (and a "
            "seeded sample against the live platform), not against agenda PDFs.",
            "Decisions made by state siting boards are not counted; where the state decides, the "
            "local record is thin.",
            "Many rows have no published outcome yet (see `outcome`).",
        ],
        "update": (
            "The README proposes re-running the keyword query on new agenda items each week as "
            "an alert feed. Not scheduled yet."
        ),
        "leads": [
            ("es-0075", "{government}, {state}, {date}: {item}. Vote: {vote}."),
            ("es-0012", "{government}, {state}, {date}: {item}."),
            ("es-0039", "{government}, {state}, {date}: {item}."),
        ],
    },
    "immigration-enforcement": {
        "title": "Local actions on immigration enforcement",
        "file": "evidence.csv",
        "covers": (
            "Local actions on immigration enforcement: 287(g) agreements with ICE, detention "
            "contracts and siting rules, cooperation and non-cooperation policies, enforcement "
            "funding, oversight reports, services funded in response, and resolutions. "
            "`ice_287g_list` sets each row beside ICE's own list of signed agreements."
        ),
        "group": ("cls", "Kind of action", {
            "resolution_statement": "Resolution or statement",
            "cooperation_policy": "Policy on cooperation with immigration authorities",
            "oversight_review": "Oversight (detainer reports, forums, hearings)",
            "discussion": "Discussion",
            "funding_enforcement": "Federal or state enforcement funding",
            "agreement_287g": "287(g) agreement with ICE",
            "response_services": "Services funded in response to enforcement",
            "facility_siting": "Detention-facility siting rules",
            "detention_contract": "Detention contract",
        }),
        "blind": [
            "Agenda titles only, not attachments.",
            "A sheriff can sign a 287(g) agreement without a board vote, so agreements on ICE's "
            "list may never reach an agenda.",
            "Agendas from January 2026 only (all platforms, since the 2026-12-03 re-run); "
            "earlier decisions are not in the window.",
            "Many rows have no outcome recorded yet.",
        ],
        "update": (
            "The README proposes a monthly re-run against a fresh copy of ICE's 287(g) file, so "
            "new agreements in indexed governments become alerts. Not scheduled yet."
        ),
        "leads": [
            ("ie-0141", "{government}, {state}, {date}: a 287(g) Task Force Model agreement with "
             "ICE, outcome {outcome}, votes {votes}. Two more rows that day (ie-0142, ie-0143) "
             "have the same title."),
            ("ie-0115", "{government}, {state}, {date}: an Intergovernmental Service Agreement "
             "with ICE, outcome {outcome}, votes {votes}. The same meeting approved a subcontract "
             "with The GEO Group (ie-0116)."),
            ("ie-0034", "{government}, {state}, {date}: \"{quote}\" Outcome: {outcome}."),
        ],
    },
    "local-ai": {
        "title": "Local government decisions about AI",
        "file": "evidence.csv",
        "covers": (
            "Agenda items on artificial intelligence: a government's own AI-use policy, buying or "
            "renewing AI tools, grants, task forces, training, and rules on others' use of AI. "
            "Policing AI also in the surveillance pilot is marked in `surveillance_pilot_row`. "
            "Data-center moratoria belong to the data-center pilot, not here."
        ),
        "group": ("cls", "Kind of action", {
            "policy_rules": "Policy or rules",
            "discussion": "Discussion",
            "contract_new": "New contract",
            "contract_renewal": "Contract renewal",
            "funding_grant": "Funding or grant",
            "other_resolution": "Other resolution",
            "training": "Training",
            "task_force": "Task force or board",
            "ai_use_disclosure": "AI-use disclosure",
            "oversight_review": "Oversight review",
        }),
        "blind": [
            "Agenda titles only: software with AI features that the title does not mention is "
            "not counted, so purchases are undercounted.",
            "Agendas from January to December 2026 on Legistar, CivicClerk and eScribe after the "
            "re-run over the 2026 backfill; the set leans to large places.",
            "Many rows have no recorded outcome yet; a few stored outcomes conflict with their "
            "action text, so check minutes before citing an outcome. The attachments pass covers "
            "the first pass's rows only.",
            "Texas AI-training items meet a state requirement, not a local choice.",
        ],
        "update": (
            "Re-run over the 2026 backfill on 2026-12-03 with the same query and triage rules. "
            "The README proposes a weekly re-run over the agenda-items index as an alert feed "
            "(a query, no crawl). Not scheduled yet."
        ),
        "leads": [
            ("ai-0054", "{government}, {state}, {date}: a {amount} agreement with {vendor} for an "
             "AI-guided plan review platform, action \"{action}\"."),
            ("ai-0044", "{government}, {state}, {date}: \"{quote}\" Action: {action}."),
            ("ai-0093", "{government}, {state}, {date}: \"{quote}\" Outcome: {outcome}."),
        ],
    },
    "opioid-settlements": {
        "title": "Opioid settlement money in local meetings",
        "file": "evidence.csv",
        "covers": (
            "What local governments did with national opioid settlement money: joining "
            "settlements, spending decisions, spending plans and rules, advisory-committee "
            "actions, grants funded by settlement money, reports, and closed sessions on the "
            "litigation. Amounts are as each item states them."
        ),
        "group": ("cls", "Kind of decision", {
            "allocation": "Spending decision",
            "participation": "Joined a settlement",
            "plan": "Spending plan, program or rule",
            "funds_in": "Grant applied for or accepted",
            "committee": "Advisory committee",
            "report": "Report",
            "litigation": "Closed session on litigation",
            "fund_transfer": "Cash transfer out of a settlement fund",
        }),
        "blind": [
            "Agendas from January 2026 on all three platforms since the 2026-12-03 re-run over "
            "the backfill; counts by month or by government still partly reflect what each "
            "platform publishes.",
            "Items that say \"opioid\" but not where the money comes from were set aside "
            "(`excluded.csv`; for the re-run, `rerun_triage.csv`).",
            "Legistar attachment files were not read (robots.txt disallows them).",
            "Amounts are what an item states (a contract's total), not money paid; not audited.",
        ],
        "update": (
            "Re-run over the 2026 backfill on 2026-12-03 with the same query and triage rules. "
            "Next: state cross-checks beyond NC and VA, and the CivicClerk attachments of the "
            "re-run's \"source not stated\" items (see the README)."
        ),
        "leads": [
            ("os-0140", "{government}, {state}, {date}: an allocation stating ${amount_stated}, "
             "outcome {outcome}."),
            ("os-0239", "{government}, {state}, {date}: \"{quote}\" Action: {action}."),
            ("os-0220", "{government}, {state}, {date}: \"{quote}\" Outcome: {outcome}."),
        ],
    },
    "police-settlements": {
        "title": "Police, sheriff and jail settlements in 2026 agendas",
        "file": "evidence.csv",
        "covers": (
            "Decisions to settle or pay claims that the record itself ties to a police "
            "department, sheriff's office, jail or named officer. Settlements that name only the "
            "parties or the case are not counted."
        ),
        "group": ("agency_kind", "Agency", {
            "police": "Police department",
            "jail": "Jail",
            "sheriff": "Sheriff's office",
        }),
        "blind": [
            "Most settlements on agendas name only the case, not the department; those are not "
            "counted (`excluded.csv` lists them by reason), so this is a floor, not a total.",
            "What a claim alleged is rarely on the agenda (see `claim_type_stated`).",
            "Closed-session items on police cases show that cases are active, not what they cost.",
            "Only governments whose agendas are on Legistar, CivicClerk or eScribe are covered, "
            "which leans to larger places.",
        ],
        "update": (
            "Re-run on 2026-12-03 over the January to September 2026 backfill (same query, new "
            "rows appended, first-pass rows unchanged; see the README). Next: read the new "
            "Legistar staff reports and minutes for settlements whose titles name only the case."
        ),
        "leads": [
            ("ps-0034", "{government}, {state}, {date}: approved a settlement stating "
             "${amount_stated} in case {case_number}; department stated: "
             "{department_stated}."),
            ("ps-0028", "{government}, {state}, {date}: a settlement stating ${amount_stated}; "
             "the claim type the record states is {claim_type_stated}. Vote: {vote}."),
            ("ps-0001", "{government}, {state}, {date}: a payment stating ${amount_stated} from "
             "the \"liability claims\" account; department stated: {department_stated}."),
        ],
    },
    "surveillance-tech": {
        "title": "Local decisions on police surveillance technology",
        "file": "evidence.csv",
        "covers": (
            "Agenda items that name license-plate readers, police drones, real-time crime centers "
            "and analytics software, gunshot detection, facial recognition, or a surveillance "
            "ordinance: purchases, renewals, grants, use policies, oversight reports, and items to "
            "ban, end or defund a system."
        ),
        "group": ("tech", "Technology", {
            "alpr": "License-plate readers (ALPR)",
            "surveillance_general": "Surveillance ordinances and oversight",
            "rtcc_analytics": "Real-time centers and analytics",
            "drone": "Drones",
            "multiple": "Several at once",
            "gunshot": "Gunshot detection",
            "facial_recognition": "Facial recognition",
        }),
        "blind": [
            "Agenda titles only, not attachments or minutes.",
            "Agendas from January to December 2026 on Legistar, CivicClerk and eScribe after the "
            "re-run over the 2026 backfill; the set leans to large places.",
            "Outcomes are blank where the platform has not recorded one.",
            "Counter-drone systems, body cameras, plain security cameras and parking-only plate "
            "readers are left out.",
        ],
        "update": (
            "Re-run over the 2026 backfill on 2026-12-03 with the same query and triage rules. "
            "The README proposes a weekly re-run over the agenda-items index as an alert feed "
            "(a query, no crawl). Not scheduled yet."
        ),
        "leads": [
            ("st-0294", "{government}, {state}, {date}: \"{quote}\" Action: {action}."),
            ("st-0239", "{government}, {state}, {date}: \"{quote}\" Outcome: {outcome}, votes "
             "{votes}."),
            ("st-0280", "{government}, {state}, {date}: a {amount} addendum with {vendor}, "
             "outcome {outcome}. \"{quote}\""),
        ],
    },
    "tax-incentives": {
        "title": "Local tax breaks and incentive deals",
        "file": "evidence.csv",
        "covers": (
            "Tax abatements, PILOT and FILOT agreements, TIF and reinvestment districts, Texas "
            "Chapter 380/381 agreements, enterprise zones, revenue bonds and cash incentive "
            "grants, plus incentive and NDA policies and secrecy signals (code names, closed "
            "sessions). Deal terms read from staff reports are in `deal_terms.csv`."
        ),
        "group": ("instrument", "Instrument", {
            "tif": "TIF or reinvestment district",
            "grant_or_agreement": "Grant or incentive agreement",
            "ch380_381": "Texas Chapter 380/381 agreement",
            "abatement": "Tax abatement",
            "pilot": "PILOT / FILOT (payment in lieu of tax)",
            "cra_exemption": "Community Reinvestment Area exemption",
            "revenue_bond": "Revenue bonds",
            "enterprise_zone": "Enterprise zone",
            "": "Not stated",
            "nmtc": "New Markets Tax Credit",
        }),
        "blind": [
            "Counts reflect where agendas are loaded, not where incentives are most common; "
            "Texas leads partly because its incentives have distinctive names.",
            "Agenda titles rarely state jobs, amounts or recipients; `deal_terms.csv` adds what "
            "staff reports say, but Legistar attachment files were not read (robots.txt).",
            "Figures are caps, estimates and awards of different kinds; do not add them up.",
            "Many rows show no outcome yet.",
        ],
        "update": (
            "The README proposes running the same query weekly as an alert feed as more "
            "governments' agendas load. Not scheduled yet."
        ),
        "leads": [
            ("ti-0201", "{government}, {state}, {date}: a Chapter 380 agreement with {recipient}; "
             "the item states {amount_stated}. Outcome: {outcome}."),
            ("ti-0090", "{government}, {state}, {date}: revenue bonds of up to {amount_stated}, "
             "outcome {outcome}. \"{quote}\""),
            ("ti-0146", "{government}, {state}, {date}: a fee-in-lieu-of-tax agreement with a "
             "party named only as {secrecy_signal}, vote {vote_tally}."),
        ],
    },
    "no-bid-contracts": {
        "title": "No-bid and emergency contracts in local agendas",
        "file": "evidence.csv",
        "covers": (
            "Contract decisions whose own official record says the contract skipped normal "
            "competitive bidding: sole or single source, emergency procurement, bidding waived "
            "or exempted, cooperative or state-contract purchases, and change orders or "
            "amendments that add a quarter or more to a contract. Cooperative purchases are "
            "legal and usually competed once by the agency that let the master contract; they "
            "are listed because the buying government ran no competition of its own."
        ),
        "group": ("route", "Route stated in the record", {
            "cooperative": "Cooperative / piggyback / state contract",
            "sole_source": "Sole or single source",
            "bid_waiver": "Bidding waived or exempted",
            "emergency": "Emergency procurement",
            "change_order": "Change order or amendment adding a quarter or more",
        }),
        "blind": [
            "Agenda-writing habits drive the counts: a few governments write the route into "
            "every title, while many approve sole-source and emergency buys under titles that "
            "never say so. Those are missed.",
            "Titles and action text only. Staff reports, which usually hold the reason, were "
            "not read; `justification_stated` is often only the label.",
            "Change orders count only when the title states both figures.",
            "Emergency buys below a council's threshold never reach an agenda.",
            "eScribe matters were not parsed. Many governments have items only from late 2026.",
            "Amounts are as stated (caps, estimates, annual figures), not money paid. Do not "
            "add them up.",
            "Rows were read by language models following `reader_rubric.md`; a hand check is "
            "the only second read (see the README).",
        ],
        "update": (
            "The README proposes a weekly re-run as an alert feed as the backfill fills in 2026, "
            "and adding eScribe item parsing. Not scheduled yet."
        ),
        "leads": [
            ("nb-0677", "{government}, {state}, {date}: an emergency purchase with {vendor} "
             "stating {amount_stated} ({subject}). Stated basis: \"{justification_stated}\". "
             "Outcome: {outcome}."),
            ("nb-1383", "{government}, {state}, {date}: an agreement with {vendor} for "
             "{subject}, stating {amount_stated}. Stated basis: \"{justification_stated}\". "
             "Outcome: {outcome}."),
            ("nb-0338", "{government}, {state}, {date}: {subject} from {vendor}, stating "
             "{amount_stated}. Stated basis: \"{justification_stated}\". Vote: {vote}."),
        ],
    },
    "housing-zoning": {
        "title": "Local housing and land-use decisions",
        "file": "evidence.csv",
        "covers": (
            "Agenda items on housing and land use: rezonings that allow housing, accessory "
            "dwelling unit (ADU) and missing-middle rules, short-term rental rules, inclusionary "
            "zoning, minimum-lot and parking reforms, and camping or encampment ordinances. "
            "Private individuals' names in titles are replaced with `[name removed]`; companies "
            "and officials acting in office are kept."
        ),
        "group": ("topic", "Topic", {
            "rezoning": "Rezonings that allow housing",
            "short_term_rental": "Short-term rentals",
            "adu_middle": "ADUs and missing-middle housing",
            "camping_encampment": "Camping and encampments",
            "inclusionary": "Inclusionary zoning",
            "lot_parking": "Minimum lot size and parking",
        }),
        "blind": [
            "Only Legistar, CivicClerk and eScribe governments; AgendaCenter and self-hosted "
            "sites were not searched. Agendas from January 2026 on all three platforms since the "
            "2026-12-03 re-run over the backfill.",
            "Titles only: a rezoning whose target district is only in the staff report is "
            "missed, and so is an ADU rule inside an omnibus code update.",
            "Rezoning counts follow title habits: a few counties put districts in every title.",
            "Units are understated: most rezoning titles state no unit count.",
            "Each motion is its own row, so \"passed\" can mean a continuance or a first "
            "reading. Check votes in the minutes.",
            "Single-property permits, variances and appeals are left out on purpose.",
            "Stored source copies are the platform's original answers and still carry the names "
            "this file removes.",
        ],
        "update": (
            "Re-run over the 2026 backfill on 2026-12-03 with the same queries and triage rules. "
            "The README proposes a weekly re-run over the agenda-items index as an alert feed "
            "(a query, no crawl). Not scheduled yet."
        ),
        "leads": [
            ("hz-0932", "{government}, {state}, {date}: a rezoning of {acres} acres from {from_zone} "
             "to {to_zone} stating {units} units. \"{quote}\""),
            ("hz-0439", "{government}, {state}, {date}: \"{quote}\" Outcome: {outcome}, votes "
             "{votes}."),
            ("hz-0250", "{government}, {state}, {date}: \"{quote}\" Outcome: {outcome}, votes "
             "{votes}."),
        ],
    },
}


def fmt_int(n):
    return f"{n:,}"


def fmt_people(n):
    return f"{n / 1e6:.1f}M" if n >= 1e6 else fmt_int(n)


def short(text, n=200):
    text = " ".join(text.split())
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


def card(slug, cfg):
    folder = os.path.join(ROOT, f"{slug}-pilot")
    rows = list(csv.DictReader(open(os.path.join(folder, cfg["file"]), encoding="utf-8")))
    by_id = {r["row_id"]: r for r in rows}
    govs = {}
    for r in rows:
        govs[r["gov_id"]] = (r["state"], int(r["population"] or 0))
    states = sorted({s for s, _ in govs.values()})
    people = sum(p for _, p in govs.values())
    dates = sorted(r["date"] for r in rows if r["date"])
    first_id, last_id = rows[0]["row_id"], rows[-1]["row_id"]
    out = []
    w = out.append

    w(f"# Data card: {cfg['title']}")
    w("")
    w(
        f"_Open Data Works topic pilot. Card written {TODAY} by `../data_cards.py`; every number "
        f"is counted from [`{cfg['file']}`]({cfg['file']}). Method and limits: "
        f"[`README.md`](README.md). Plain summary: [`SUMMARY.md`](SUMMARY.md)._"
    )
    w("")
    w("## What it covers")
    w("")
    w(cfg["covers"])
    w("")
    span = f"{dates[0]} to {dates[-1]}"
    upcoming = sum(1 for d in dates if d > TODAY)
    w(
        f"**{fmt_int(len(rows))} rows in {fmt_int(len(govs))} governments across {len(states)} "
        f"states, serving {fmt_people(people)} people.** Meeting dates {span}"
        + (
            f" ({upcoming} {'row is a meeting' if upcoming == 1 else 'rows are meetings'} still to "
            "come on a published agenda)."
            if upcoming
            else "."
        )
    )
    w("")
    col, label, names = cfg["group"]
    counts = Counter(r[col] for r in rows)
    gov_counts = defaultdict(set)
    for r in rows:
        gov_counts[r[col]].add(r["gov_id"])
    w(f"| {label} | Rows | Governments |")
    w("| --- | ---: | ---: |")
    for key, n in counts.most_common():
        w(f"| {names.get(key, key)} | {fmt_int(n)} | {len(gov_counts[key])} |")
    w("")
    platforms = Counter(r["platform"] for r in rows)
    w(
        "Source platforms: "
        + ", ".join(f"{k} {fmt_int(v)}" for k, v in platforms.most_common())
        + " rows."
    )
    w("")

    w("## Counts by state")
    w("")
    per = defaultdict(lambda: [0, set(), 0])
    for r in rows:
        per[r["state"]][0] += 1
        if r["gov_id"] not in per[r["state"]][1]:
            per[r["state"]][1].add(r["gov_id"])
            per[r["state"]][2] += int(r["population"] or 0)
    w("| State | Rows | Governments | People served |")
    w("| --- | ---: | ---: | ---: |")
    for st, (n, g, p) in sorted(per.items(), key=lambda kv: (-kv[1][0], kv[0])):
        w(f"| {st} | {fmt_int(n)} | {len(g)} | {fmt_int(p)} |")
    w("")
    w(
        "These counts show where Open Data Works has loaded agendas, not where the activity is "
        "most common. Do not compare states as rates."
    )
    w("")

    w("## How precise it is")
    w("")
    for c, what in (
        ("quote_check", "Quote check against the record"),
        ("stored_check", "Quote check against the stored copy"),
        ("live_check", "Live re-fetch of the official record"),
        ("field_check", "Vendor, amount and basis each checked word for word"),
    ):
        if c in rows[0]:
            parts = ", ".join(f"{k or 'blank'} {v}" for k, v in Counter(r[c] for r in rows).most_common())
            w(f"- **{what}** (`{c}`): {parts}.")
    # A pilot may add findings read from attachments and minutes (attachments.csv: row_id, field,
    # value, quote, source_url, sha256); the evidence file itself is left as the agenda recorded it.
    att_path = os.path.join(ROOT, f"{slug}-pilot", "attachments.csv")
    att = list(csv.DictReader(open(att_path))) if os.path.exists(att_path) else []
    att_outcome = {a["row_id"] for a in att if a["field"] == "outcome"}
    if "outcome" in rows[0]:
        blank_ids = {r["row_id"] for r in rows if not r["outcome"].strip()}
        blank = len(blank_ids)
        w(f"- **Outcome:** {blank} of {len(rows)} rows have no outcome in the record yet.")
        # Energy siting words its outcomes by hand ("approved", "motion to deny passed").
        if {r["outcome"] for r in rows} <= {"passed", "failed", "other", ""}:
            w("- **What `outcome` means:** the result of the recorded motion, not of the item. A "
              "motion to deny that passes is `passed`, so read the action in the record before "
              "citing one ([check](../../audits/agenda-outcome-2026-12-23/README.md)).")
        if att:
            filled = len(blank_ids & att_outcome)
            w(
                f"- **From attachments and minutes** (`attachments.csv`): {len(att)} quoted "
                f"findings in {len({a['row_id'] for a in att})} rows. {filled} of the {blank} "
                f"rows with no recorded outcome now have one from minutes or the matter history, "
                f"so {blank - filled} remain without; "
                f"{len(att_outcome - blank_ids)} recorded outcomes are restated from minutes or "
                f"the matter history (see the README). By field: "
                + ", ".join(
                    f"{k} {v}"
                    for k, v in Counter(a["field"] for a in att).most_common()
                )
                + "."
            )
    w(
        "- Every row links the official record (`evidence`) and the stored source it was "
        "checked against (sha256). How rows were classified, the hand checks, and what was "
        "set aside are in the README."
    )
    w("")

    w("## Blind spots")
    w("")
    for b in cfg["blind"]:
        w(f"- {b}")
    w("")

    w("## Update plan")
    w("")
    w(cfg["update"])
    w("")

    w("## How to cite")
    w("")
    w(
        f'> Open Data Works, "{cfg["title"]}" pilot evidence file, {TODAY}, '
        f"docs/research/{slug}-pilot/{cfg['file']}. CC BY 4.0."
    )
    w("")
    w(
        f"Cite a single fact by its row id (`{first_id}` to `{last_id}`) and link the "
        "government's own record in that row's `evidence` column. The data is CC BY 4.0 "
        "([`DATA-LICENSE.md`](../../../DATA-LICENSE.md))."
    )
    w("")
    w(
        f"**Receipts.** Each row is meant to have a receipt page at `{RECEIPT}<row id>` on the "
        f"Open Data Works API (for example `{RECEIPT}{first_id}`): the claim, the quote, the "
        "official link, every stored copy with its sha256 checked against this file, and the "
        "quote and re-fetch checks. The pages shipped closed (PR #280) and open when the project "
        "sets `TRUST_PAGES` to public."
        + (
            ""
            if slug in RECEIPT_PILOTS
            else " This pilot is not yet in the receipt pages' list of evidence files, so its rows "
            "have no receipt until it is added."
        )
        + " Until then, cite the `evidence` link and the stored sha256."
    )
    w("")

    w("## Report a problem")
    w("")
    w(
        "Found a wrong row? Report it here: `REPORT_PROBLEM_URL` (to be set). Give the row id "
        "and what the official record says."
    )
    w("")

    w("## Story leads")
    w("")
    w("Facts from single rows of the file, as recorded. Read the official record before reporting.")
    w("")
    for i, (rid, tmpl) in enumerate(cfg["leads"], 1):
        r = dict(by_id[rid])
        r["quote"] = short(r.get("quote", ""))
        if "item" in r:
            r["item"] = short(r["item"], 240)
        for k in ("amount_stated",):
            if r.get(k) and r[k].replace(".", "").isdigit():
                r[k] = f"{float(r[k]):,.0f}"
        for k in ("votes",):
            if r.get(k):
                tally = dict(x.split(":") for x in r[k].split(";"))
                r[k] = ", ".join(f"{tally[n]} {n}" for n in ("yes", "no", "absent", "abstain") if n in tally)
        gov = r["government"].title().replace(" Of ", " of ").replace(" And ", " and ")
        r["government"] = gov
        text = tmpl.format(**r)
        w(f"{i}. {text} Row [`{rid}`]({r['evidence']}).")
    w("")
    return "\n".join(out)


def main():
    for slug, cfg in PILOTS.items():
        path = os.path.join(ROOT, f"{slug}-pilot", "DATA_CARD.md")
        with open(path, "w", encoding="utf-8") as f:
            f.write(card(slug, cfg))
        print(path)


if __name__ == "__main__":
    main()
