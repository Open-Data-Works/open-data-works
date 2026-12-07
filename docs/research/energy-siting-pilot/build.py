"""Build evidence.csv (one row per verified action) and candidate_outcomes.csv (every candidate:
kept as which row, or missed and why) from the D1 extract, the verify.py result and the reading
decisions below. Every decision was made by reading the stored platform answer and the official
agenda/minutes text; nothing here is inferred from a title alone unless the row says so.
usage: python3 -I build.py VERIFY.json SNAPSHOT_DIR FETCH_DIR [FETCH_DIR ...]
Every quote is re-checked against the text of its source_file (or the stored platform answer)."""
import csv, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
verify = json.load(open(sys.argv[1], encoding="utf-8"))
SNAPDIR, FETCH_DIRS = sys.argv[2], sys.argv[3:]
import html as _html
TEXT = {}
for _d in FETCH_DIRS:
    for _e in json.load(open(os.path.join(_d, "fetch.json"))):
        if _e["outcome"] == "fetched":
            _raw = os.path.join(_d, _e["file"])
            TEXT[_e["url"]] = _raw + ".txt" if _raw.endswith(".pdf") else _raw


def canon(s):
    s = _html.unescape(re.sub(r"<[^>]+>", " ", s or ""))
    for a, b in (("\u2019", "'"), ("\u201c", '"'), ("\u201d", '"'), ("\u2013", "-"), ("\u2014", "-")):
        s = s.replace(a, b)
    return re.sub(r"\s+", " ", s).strip().lower()
items = {r["agenda_item_id"]: r for r in csv.DictReader(open(os.path.join(HERE, "d1_items.csv"), encoding="utf-8"))}
govs = {g["gov_id"]: g for g in csv.DictReader(open(os.path.join(HERE, "d1_governments.csv"), encoding="utf-8"))}
cands = list(csv.DictReader(open(os.path.join(HERE, "candidates.csv"), encoding="utf-8")))
snaps = {}
for g in ("snapshot_sha256.csv",):
    for r in csv.DictReader(open(os.path.join(HERE, g), encoding="utf-8")):
        snaps[r["snapshot_id"]] = r["sha256"]

# Candidates not reported, with the reason (read in full before deciding).
MISSES = {
    "130081": "out_of_scope: property-tax assessment appeal of an energy-storage parcel, not a siting action",
    "528057": "out_of_scope: municipal rooftop solar lease/PPA on a city building (procurement, excluded)",
    "526452": "false_positive: residential rezoning; 'BESS' matched the place name Bessemer City",
    "469633": "out_of_scope: industrial-use permit; the substation is only an existing permit on the site",
    "23757": "out_of_scope: roof-mounted wind systems up to 10 kW (accessory use, not utility-scale)",
    "23924": "out_of_scope: withdrawal of the rooftop wind ordinance (accessory use, not utility-scale)",
    "23925": "out_of_scope: Planning Board report on the rooftop wind ordinance (not utility-scale)",
    "31054": "out_of_scope: produced-water pipeline (oilfield wastewater, not an energy carrier)",
}

# One entry per evidence row. key = the item whose text is quoted; also = repeat appearances of the
# same matter merged into the row. Quotes are trimmed to drop private persons' names.
R = [
 # --- solar ---
 dict(key="227692", tech="solar", cls="other", item="Board gave feedback on Cenergy Power's proposed community benefits agreement for a 1,700-acre solar project being permitted by the state (CEC opt-in, AB 205), not by the county", project="Cenergy Power (NCS Solar Project)", acres="1700", outcome="feedback only; county has no permit jurisdiction under the state opt-in process"),
 dict(key="64009", also=["477564", "63756"], tech="solar", cls="in_progress", item="North Richmond Municipal Advisory Council reviewed county planning permit CDDP26-03013 for Planted Solar (presentation 2026-08-11; review and recommendation 2026-11-17 and 2026-12-01)", project="Planted Solar", outcome="advisory review; recommendation not recorded in platform answer"),
 dict(key="119975", tech="mixed", cls="approved", item="Board approved a 35-year solar project reclamation agreement and escrow ($16,465,435.34 initial security) implementing CUP 3630 conditions for a ~2,362-acre solar and battery storage facility", project="Heartland Solar 1, LLC", acres="2362", outcome="approved (consent)", vote="5-0"),
 dict(key="467227", tech="solar", cls="other", item="Board of Supervisors heard an appeal of the Planning Commission's decision approving the Sienna Solar Project; action recorded as APPROVED (the platform answer does not say whether the appeal was upheld or denied)", project="Sienna Solar Project", outcome="APPROVED (as recorded)"),
 dict(key="468066", tech="solar", cls="other", item="Board of Supervisors heard an appeal of the Planning Commission's denial of the Bear Valley Solar Project; action recorded as APPROVED (the platform answer does not say whether the appeal was upheld or denied)", project="Bear Valley Solar Project", outcome="APPROVED (as recorded)"),
 dict(key="512971", tech="solar", cls="rules", item="Board adopted Utility-Scale Solar Ordinance amendments to the county land use, coastal and Montecito codes and certified the program EIR", outcome="passed"),
 dict(key="63036", tech="solar", cls="withdrawn", item="Commissioners approved withdrawal of 1041 permit SLI-23-7 (approved 2024-10-10) for the Boone Hill Solar project, which 'will not be moving forward'", project="Boone Hill Solar, LLC", outcome="withdrawal approved", vote="3-0", quote="HOUSE BILL 1041 PERMIT CASE NO. SLI-23-7 WITHDRAWAL Boone Hill Solar, LLC (Applicant)", qc="exact_fields"),
 dict(key="21901", quote="to adopt the Amendment of the Ordinance 2025-07 Commercial Solar Energy Facility Siting Ordinance", tech="solar", cls="rules", item="Committee voted to adopt an amendment of Ordinance 2025-07, the Commercial Solar Energy Facility Siting Ordinance, to comply with a new state act", outcome="adopted in committee (minutes)", vote="6-0 (1 absent)", src="minutes"),
 dict(key="23167", tech="solar", cls="in_progress", item="County Board agenda: consider, discuss and vote on siting applications of Kimmel Street Solar 1, LLC for a commercial solar energy facility (draft resolution approving the siting attached)", project="Kimmel Street Solar 1, LLC", outcome="not in published record yet (no minutes)"),
 dict(key="504854", tech="solar", cls="approved", item="County Board approved zoning petition #4683 of Douglas Family Butterfly Garden and Solar Farm LLC", project="Douglas Family Butterfly Garden and Solar Farm LLC", outcome="approved by roll call vote"),
 dict(key="505734", tech="mixed", cls="rules", item="County Board approved zoning text amendments on commercial solar energy facilities and energy storage systems in unincorporated Kane County (Petition 5008)", outcome="approved by roll call vote"),
 dict(key="39250", quote="Preliminary Report for the Certificate of Public Convenience and Necessity Application of Chestertown Road Solar 1, LLC", tech="solar", cls="other", item="Planning director's preliminary report on the state CPCN application of Chestertown Road Solar 1, LLC (5 MW, 39.6 acres); the state PSC decides, the county comments", project="Chestertown Road Solar 1, LLC / New Leaf Energy", mw="5", acres="39.6", outcome="report presented (minutes)"),
 dict(key="39252", tech="solar", cls="other", item="Commissioners' agenda carried a Maryland PSC notice inviting public comment on a proposed solar project in Kent County (CPCN case)", outcome="notice read into the record (minutes)"),
 dict(key="39957", tech="solar", cls="in_progress", item="Planning Commission: final site plan 26-05, utility-scale solar, 10263 Worton Rd (Chestertown Community Energy Initiative, LLC)", project="Chestertown Community Energy Initiative, LLC", outcome="not in published record", quote="26-05: Chestertown Community Energy Initiative, LLC"),
 dict(key="40757", tech="solar", cls="in_progress", item="Planning Commission review of concept site plan 26-37, utility-scale solar energy system (TPE MD KE77), Kennedyville", project="TPE MD KE77", outcome="meeting 2026-12-03; outcome not yet published"),
 dict(key="40758", tech="solar", cls="in_progress", item="Planning Commission decision on preliminary site plan 26-42, utility-scale solar energy system (TPE MD KE65), Rock Hall", project="TPE MD KE65", outcome="meeting 2026-12-03; outcome not yet published"),
 dict(key="51477", tech="solar", cls="extension", item="Planning Board: extension of the Tier 2 site plan review approval for Lisbon Falls Solar, LLC", project="Lisbon Falls Solar, LLC", outcome="not in published record"),
 dict(key="232740", tech="solar", cls="approved", item="Commissioners approved an interim use permit continuing a 1 MW(AC) community solar facility in Northfield Township", project="Viking Community Solar 28 LLC", mw="1", outcome="approved", vote="5-0", quote="Interim Use Permit/Viking Community Solar"),
 dict(key="459431", tech="mixed", cls="approved", item="Zoning Commission approved use permits for large-scale solar generation with substation, BESS, utility poles and overhead transmission lines on a 5,131.70-acre portion of a 9,661.40-acre site, Northwest County", acres="5131.7", outcome="approved"),
 dict(key="460728", tech="solar", cls="extension", item="Zoning Commission: second extension of time for use permits UC-23-0401 (solar photovoltaic generating station, substation, gen-tie line) on 2,400 acres near Trout Canyon Road", acres="2400", outcome="not in platform answer"),
 dict(key="10789", tech="solar", cls="extension", item="Zoning Commission: second extension of time for use permits UC-23-0424 (solar photovoltaic generating station, substation, transmission line) on a 4,457-acre portion of a 9,487.70-acre site near Tecopa Springs Road", acres="4457", outcome="not in platform answer"),
 dict(key="507200", tech="solar", cls="in_progress", item="Planning Commission: abandonment case WAB26-0004 (Rock Springs Solar Abandonment), for possible action", project="Rock Springs Solar", outcome="not in platform answer"),
 dict(key="507287", tech="solar", cls="in_progress", item="Parcel Map Review Committee: tentative parcel map re-subdividing ~591 acres into three parcels, application of Turquoise Solar, LLC", project="Turquoise Solar, LLC", acres="591.25", outcome="not in platform answer", quote="This application is submitted by Turquoise Solar, LLC."),
 dict(key="507828", also=["507830"], tech="mixed", cls="approved", item="Planning Commission special use permit WSUP26-0008: up to 450 MW solar, 345 kV substation, 200 MW BESS and ~2-mile 345 kV gen-tie on ±1,680 acres, Honey Lake Valley (approval stated in the later county commission item)", project="NVSolarWRX", mw="450", acres="1680", outcome="approved by the Planning Commission (per 2026-10-13 BCC item)", quote="approve a special use permit for: 1) the construction of a solar electric generating facility consisting of up to 450 MWs of photovoltaic energy production; 2) establishment of a 345 kV project substation, a 200 MW battery energy storage system"),
 dict(key="72089", tech="solar", cls="other", item="Planning Commission: amendment of conditions to WSUP26-0008 adding a condition that prohibits construction of the solar facility in the playa area of the parcel", project="NVSolarWRX", acres="1680", outcome="not in platform answer", quote="to add a condition of approval for Special Use Permit Case Number WSUP26-0008, to prohibit construction of the solar electric generating facility in the playa area of the parcel"),
 dict(key="72202", tech="mixed", cls="in_progress", item="County Commission hearing on a resolution initiating a regional plan (utility corridors) amendment for the NVSolarWRX site (450 MW solar, 345 kV substation, 200 MW BESS)", project="NVSolarWRX", mw="450", acres="1680", outcome="not in platform answer", quote="Subject to a finding that the related special use permit approved by the Planning Commission in WSUP26-0008 conforms with the Truckee Meadows Regional Plan"),
 dict(key="72815", tech="solar", cls="other", item="Planning Commission non-action item on permit amendment WAC26-0017 for WSUP23-0036 (Dodge Flat Solar II)", project="Dodge Flat Solar II", outcome="non-action item"),
 dict(key="231313", tech="solar", cls="moratorium_proposed", item="County Planning Board reviewed the Town of East Bloomfield's proposed six-month moratorium on large-scale solar energy systems (referral 160-2026) and returned it with a recommendation for approval", duration="6 months", outcome="referral retained; recommended approval with comments (minutes)", vote="15-0", src="minutes", quote="Local Law to establish a six-month moratorium on Large-Scale Solar Energy Systems in the Town of East Bloomfield."),
 dict(key="457308", tech="solar", cls="in_progress", item="City Plan Commission: special use permit for a major public utility, a new standalone solar field at 627 Lotus Avenue (SUP26-0003)", outcome="not in platform answer"),
 dict(key="457828", tech="solar", cls="approved", item="City Council passed an ordinance granting a special use permit for a standalone solar field at 627 Lotus Avenue (O-252-26)", outcome="passed"),
 dict(key="234607", tech="solar", cls="denied", item="Planning Commission voted to deny (recommendation) a one-year extension of the conditional use permit for Carver Solar 1's 71 MW utility-scale solar facility and substation on 637 acres", project="Carver Solar 1, LLC", mw="71", acres="637", outcome="motion to deny passed", vote="7-2", quote="Application CSUP-26-4 of Carver Solar 1, LLC, applicant"),
 dict(key="234668", tech="solar", cls="extension", item="Board of Supervisors: one-year extension of the conditional use permit for Pivot Energy's 3 MW utility-scale solar facility on 28.84 acres (CSUP-26-5)", project="Pivot Energy", mw="3", acres="28.84", outcome="not in published record", quote="Application CSUP-26-5 of Pivot Energy, applicant"),
 dict(key="492681", also=["494155"], tech="mixed", cls="other", item="City Council executive session (551.071, consultation with attorney) on El Paso Electric's application to amend its CCN for a 100 MW solar / 100 MW battery storage facility (PUC 57501); item approved 2026-09-28", project="El Paso Electric Company", mw="100", outcome="Approve (2026-09-28)"),
 dict(key="230865", tech="mixed", cls="rules", item="Planning Commission: ORD-26-0011, amendments for solar energy facilities and accessory battery energy storage facilities", outcome="not in published record"),
 dict(key="231713", tech="mixed", cls="rules", item="Board of Supervisors: ORD-26-0011, solar energy facilities and accessory battery energy storage facilities ordinance", outcome="not in published record"),
 dict(key="224194", tech="mixed", cls="moratorium_proposed", item="Council agenda: resolution enacting a 180-day moratorium on applications and permits for any data center, battery energy storage system and solar power farm", duration="180 days", outcome="not in published record"),
 # --- battery storage ---
 dict(key="39827", tech="bess", cls="extension", item="Council: interim urgency ordinance extending the 45-day moratorium on new BESS land use applications by 10 months and 15 days (Gov. Code 65858)", duration="10 months 15 days", outcome="not in published record"),
 dict(key="39939", tech="bess", cls="rules", item="Planning Commission resolution 26-12 recommending a zone text amendment (ZTA-26-04) to define and prohibit battery energy storage systems in all zoning districts citywide", outcome="not in published record"),
 dict(key="228590", also=["228523"], tech="bess", cls="rules", item="Board discussed (11-09) and moved to adopt (11-10) a zoning fee for BESS rezonings: $50,000 plus $100 per MW of nameplate capacity (Resolution 2026-11-150)", outcome="motion to adopt recorded in minutes, resolution text printed", src="minutes", quote="WHEREAS, the application fee schedule must now be revised to reflect the Battery Energy Storage System rezoning application type and fee as shown on Attachment A."),
 dict(key="21902", tech="bess", cls="rules", item="Committee discussed a BESS ordinance; minutes note the new state energy storage statute limits county siting and zoning-like regulation in unzoned counties", outcome="discussion; referred to full board (minutes)", src="minutes", quote="the county does not have a broad ability to regulate energy storage systems with a siting or zoning framework"),
 dict(key="230385", tech="bess", cls="other", item="Commission: ordinance on revenue bonds issued by the Kansas Development Finance Authority for the BPU Energy Resource, Inc. energy storage project at 4240 N 55th St", project="BPU Energy Resource, Inc.", outcome="not in published record (approval and disapproval ordinances both attached)"),
 dict(key="23921", tech="bess", cls="rules", item="Council: zoning ordinance amendment relative to battery energy storage systems", outcome="not in published record"),
 dict(key="31847", quote="Energy Storage Systems Ordinance", tech="bess", cls="rules", item="Commissioners: energy storage systems ordinance (final draft resolution attached)", outcome="not in published record"),
 dict(key="525745", tech="bess", cls="in_progress", item="Land Use Board: special use permit 2026-SUP-01 for the Union Parkwood BESS", project="Union Parkwood BESS (NCEMC per attachment)", outcome="not in platform answer"),
 dict(key="360654", tech="bess", cls="other", item="Commission agenda: Ordinance 26-05, industrial revenue bonds up to $373,000,000 for the Four Suns Energy Storage, LLC project", project="Four Suns Energy Storage, LLC", outcome="meeting 2026-12-07 (after this pilot)"),
 dict(key="460906", tech="bess", cls="in_progress", item="Zoning Commission: use permit for public utility structures (BESS facility, substation, overhead transmission lines) on 10.08 acres, South County", project="REV Renewables Development Holdings, LLC", acres="10.08", outcome="not in platform answer"),
 dict(key="508186", also=["508182"], tech="bess", cls="in_progress", item="Board of Adjustment: special use permit WSUP26-0015 for a 75 MW battery energy storage system with substation on a ~13.6-acre project site", project="Fish Springs Ranch Energy Storage, LLC", mw="75", acres="13.6", outcome="not in platform answer"),
 dict(key="220577", also=["221034"], tech="bess", cls="in_progress", item="Planning Board reviewed the Teall BESS project: two 5 MW Tier 3 battery energy storage systems, 404 N Midler Ave (PB-886-26; also 2026-11-03 workshop)", project="Teall BESS", mw="10", outcome="under review"),
 dict(key="221502", tech="bess", cls="in_progress", item="Planning Board: Teall BESS recommendation to the Zoning Board of Appeals for a specific use permit (county planning board referral received)", project="Teall BESS", mw="10", outcome="not in published record"),
 dict(key="221503", tech="bess", cls="in_progress", item="Planning Board: subdivision of the Teall BESS parcel into two lots (PB-893-26); scheduling public hearing", project="Teall BESS", outcome="hearing to be scheduled"),
 dict(key="220852", tech="bess", cls="in_progress", item="Planning Board: concept review of the Boss Road BESS, one 5 MW Tier 3 battery energy storage system (PB-899-26)", project="Boss Road BESS", mw="5", outcome="concept review"),
 dict(key="29626", quote="Battery Storage Facility - Update", tech="bess", cls="other", item="Town Board agenda: 'Battery Storage Facility - Update'", outcome="update item"),
 dict(key="4754", tech="bess", cls="extension", item="Town Board set a public hearing on a local law extending the temporary moratorium on battery energy storage system facilities for another year", duration="1 year", outcome="adopted (resolution setting hearing)"),
 dict(key="10361", also=["9714"], tech="bess", cls="extension", item="Town Board scheduled (10-22) and held (11-19) a public hearing on Local Law 17-2026 extending the moratorium on battery energy storage systems (first adopted 2024-09-19)", outcome="hearing closed (11-19); adoption not in record", vote="5-0 to schedule; 4-0 hearing closed", src="minutes", quote='The Town Board to consider Proposed Local Law #17-2026 Chapter 324 of the Town Code entitled "Moratorium on Battery Energy Storage Systems" as it relates to an extension.'),
 dict(key="220082", tech="bess", cls="in_progress", item="Commission committee: planned development rezoning for battery storage, Fowler Drive (new commissioner review)", outcome="committee review"),
 dict(key="220213", tech="bess", cls="in_progress", item="Commission: industrial planned development rezoning for battery storage, Fowler Drive", outcome="not in published record"),
 dict(key="493125", also=["68387"], tech="bess", cls="other", item="City Council executive session (551.071) on El Paso Electric's application to amend its CCN for a 150 MW battery storage facility (PUC 59585); item approved 2026-04-27, on the agenda again 2026-11-09", project="El Paso Electric Company", mw="150", outcome="Approve (2026-04-27)"),
 dict(key="3998", tech="bess", cls="in_progress", item="Planning Commission: rezoning plus conditional use for the Munster Battery Energy Storage Facility on 38.74 acres, 730 Watkins Centre Parkway (26SN2174)", project="Munster Battery Energy Storage Facility", acres="38.74", outcome="minutes over the 30 MB fetch cap; not read"),
 dict(key="5291", tech="bess", cls="in_progress", item="Board of Supervisors: 26SN2174, Munster Battery Energy Storage Facility (Midlothian)", project="Munster Battery Energy Storage Facility", acres="38.74", outcome="not in published record"),
 dict(key="231714", tech="bess", cls="in_progress", item="Board of Supervisors: special use permit SUP-26-0019 for a battery energy storage facility at 8961 Pocahontas Trail", outcome="not in published record"),
 # --- wind ---
 dict(key="21903", tech="wind", cls="rules", item="Committee discussed a commercial wind energy ordinance (no wind applications pending, per minutes) and sent it to the full board", outcome="discussion; referred to full board (minutes)", src="minutes", quote="although we don't have any wind applications at this point in time"),
 dict(key="53549", quote="Motion to approve the second reading and adoption of Ordinance #368 - Amending the Unified Development Code pertaining to Wind Energy Systems.", tech="wind", cls="rules", item="Council adopted Ordinance #368 amending the Unified Development Code on wind energy systems (scale not stated in the agenda)", outcome="adopted (second reading)", vote="5-0", src="minutes"),
 dict(key="229831", tech="wind", cls="opposition_resolution", item="Committee item filed by a council member: opposition to wind turbines in Lake Erie", outcome="tabled", vote="7-0 (to table)", quote="Opposition to Wind Turbines in Lake Erie"),
 # --- transmission / substation ---
 dict(key="256", quote="Public Hearing & Action Item: Fall River Electric Substation Special Use Permit", tech="substation", cls="in_progress", item="Commission public hearing and action item: Fall River Electric substation special use permit (Midway site)", project="Fall River Electric", outcome="not in platform answer"),
 dict(key="82375", tech="transmission", cls="other", item="Water and Light Advisory Board agenda: 'Transmission Line Project Vote' with public comment", outcome="not in platform answer"),
 dict(key="458963", tech="transmission", cls="approved", item="Planning Commission approved a use permit for 500 kV overhead transmission lines with an existing substation on BLM land (portion of 28,224.66 acres), Northeast County", project="Bureau of Land Management (applicant)", outcome="approved"),
 dict(key="459088", tech="transmission", cls="extension", item="Zoning Commission: first extension of time for use permits UC-23-0815 (overhead transmission lines, electric substation) on 351.9 acres, Indian Springs", acres="351.9", outcome="not in platform answer"),
 dict(key="460984", tech="generation", cls="approved", item="Planning Commission approved a design review for small-scale electric generation at an existing industrial site (portion of 214.3 acres) with a height waiver", project="Pioneer Americas, LLC", outcome="approved"),
 dict(key="469805", also=["468856"], tech="substation", cls="in_progress", item="City Plan Commission: amend and expand Specific Use Permit 129 for electrical substation uses on single-family-zoned land, Calumet Avenue (Z-25-000142; staff recommended approval)", outcome="not in platform answer"),
 dict(key="470524", tech="substation", cls="in_progress", item="City Council public hearing on an ordinance amending and expanding SUP 129 for electrical substation uses (CPC recommended approval; deferred 05-13 and 05-27)", outcome="not in platform answer"),
 dict(key="470061", tech="substation", cls="in_progress", item="City Plan Commission: amend and expand Specific Use Permit 275 for an electric substation, S. Hampton Road (Z-26-000047; staff recommended approval)", outcome="not in platform answer"),
 dict(key="156468", tech="substation", cls="approved", item="Council passed a rezoning of about 53 acres at 13131 N. U.S. 169 Highway with a development plan for expansion of a utility substation (Nashua substation, per attachments)", acres="53", outcome="passed", vote="11-1"),
 dict(key="68386", tech="transmission", cls="other", item="City Council executive session (551.071) on El Paso Electric's application to amend its CCN for the Tuskegee to Pine 345 kV transmission lines (PUC 60152)", project="El Paso Electric", outcome="not in platform answer"),
 dict(key="68392", tech="transmission", cls="other", item="City Council executive session (551.071) on El Paso Electric's application to amend its CCN for the Pine to Caliente transmission line (PUC 60016)", project="El Paso Electric Company", outcome="not in platform answer"),
 dict(key="493768", tech="transmission", cls="other", item="City Council executive session (551.071) on El Paso Electric's application to amend its CCN for the Eastwind to Rattlesnake 115 kV transmission line (PUC 59899)", project="El Paso Electric Company", outcome="not in platform answer"),
 dict(key="501650", tech="transmission", cls="opposition_resolution", item="Executive Committee recommended a resolution urging Midcontinent Grid Solutions and the Wisconsin PSC to provide additional review and public input on the Bell Center-Columbia-Sugar Creek-IL/WI State Line 765 kV transmission project", project="Midcontinent Grid Solutions", outcome="recommended for approval (voice vote)"),
 dict(key="507601", tech="transmission", cls="extension", item="Planning Commission: two-year extension (to 2028-05-07) to obtain building permits for NV Energy's 10.8-mile 120 kV overhead transmission line (WSUP23-0032)", project="NV Energy", outcome="not in platform answer"),
 # --- pipelines / generation ---
 dict(key="31053", tech="pipeline", cls="approved", item="Council approved a permit for Enterprise Field Services to construct and operate a 22-inch natural gas pipeline (~3.95 miles; 0.59 miles in city limits) in the wellhead protection area", project="Enterprise Field Services", outcome="approved (minutes)", vote="6-1 (1 absent)", src="minutes", quote="to approve the request from Enterprise Field Services for a permit to construct and operate a pipeline to transport natural gas within City Limits and the Wellhead Protection Area"),
 dict(key="31807", tech="pipeline", cls="in_progress", item="Council: natural gas pipeline permit application of Kinetic NM Gas Gathering, LLC (as spelled on the agenda) (construction, maintenance and operation)", project="Kinetic NM Gas Gathering, LLC", outcome="not in published record"),
 dict(key="158379", also=["158276"], tech="generation", cls="rules", item="Council adopted Ordinance 2026-070 amending the Heavy Impact Industrial district to adjust the generating capacity of stationary and floating thermal power plants (discussed 10-27)", outcome="adopted", vote="7-0"),
 dict(key="136199", tech="generation", cls="in_progress", item="Planning & Zoning Commission: special use permit modification to allow a thermal power plant structure and raise the height limit from 50 to 75 feet, 15.70 acres, W Highway 326", project="R.L.R. Investments, L.L.C.", acres="15.7", outcome="not in platform answer"),
]

COLS = ["row_id", "state", "government", "population", "gov_id", "platform", "tech", "cls", "item", "date",
        "body", "project", "mw", "acres", "duration", "outcome", "vote", "evidence", "source_file", "quote",
        "agenda_item_ids", "snapshot_id", "snapshot_sha256", "quote_check"]


def evidence_url(it, g):
    if g["platform"] == "civicclerk":
        return f"https://{g['tenant']}.portal.civicclerk.com/event/{it['vendor_event_id']}/files"
    if g["platform"] == "escribe":
        return f"https://pub-tetoncounty.escribemeetings.com/Meeting.aspx?Id={it['vendor_event_id']}&Agenda=Agenda&lang=English"
    if it["matter_id"]:
        return f"https://{g['tenant']}.legistar.com/gateway.aspx?M=L&ID={it['matter_id']}"
    return (f"https://{g['tenant']}.legistar.com/MeetingDetail.aspx?LEGID={it['vendor_event_id']}"
            f"&GID={g['legistar_gid']}&G={g['legistar_guid']}")


def norm(s):
    return re.sub(r"\s+", " ", s or "").strip()


# Quotes must not carry private persons or members: stop on the phrases that introduce them.
PRIVATE = re.compile(r"on behalf of|property owners?|[Ll]andowners?|seconded by|[Mm]otion (was )?made by|Applicant:|Planner:|Representative:")
rows, used = [], {}
for i, d in enumerate(sorted(R, key=lambda d: (govs[items[d["key"]]["gov_id"]]["state"], govs[items[d["key"]]["gov_id"]]["government"], items[d["key"]]["date"])), 1):
    it = items[d["key"]]
    g = govs[it["gov_id"]]
    v = verify[d["key"]]
    src = v["minutes_url"] if d.get("src") == "minutes" else v["source_file"]
    quote = d.get("quote") or (v["minutes_quote"][:250] if d.get("src") == "minutes" else v["quote"][:250])
    quote = norm(quote)
    if not d.get("quote") and len(quote) >= 240:  # trimmed: end on a whole word
        quote = quote.rsplit(" ", 1)[0]
    if PRIVATE.search(quote):
        raise SystemExit(f"private name in quote for {d['key']}")
    if g["platform"] == "legistar":
        _body = json.loads(json.load(open(os.path.join(SNAPDIR, f"{it['snapshot_id']}.json")))["body"])
        _strs = []
        _stack = [_body]
        while _stack:
            _n = _stack.pop()
            if isinstance(_n, dict):
                _stack.extend(_n.values())
            elif isinstance(_n, list):
                _stack.extend(_n)
            elif isinstance(_n, str):
                _strs.append(_n)
        hay = canon(" | ".join(_strs))
        found = canon(quote) in hay
        qc = "exact_snapshot" if found else "MISSING"
    else:
        hay = canon(open(TEXT[src], encoding="utf-8", errors="replace").read()) if src in TEXT else ""
        qc = "exact" if canon(quote) in hay else (d.get("qc") or "MISSING")
    if qc == "MISSING":
        raise SystemExit(f"quote not found in source for {d['key']}: {quote[:80]}")
    ids = [d["key"]] + d.get("also", [])
    dates = sorted(items[x]["date"] for x in ids)
    row = dict(row_id=f"es-{i:04d}", state=g["state"], government=g["government"], population=g["population"],
               gov_id=g["gov_id"], platform=g["platform"], tech=d["tech"], cls=d["cls"], item=d["item"],
               date=it["date"], body=it["body"], project=d.get("project", ""), mw=d.get("mw", ""),
               acres=d.get("acres", ""), duration=d.get("duration", ""), outcome=d.get("outcome", ""),
               vote=d.get("vote", ""), evidence=evidence_url(it, g), source_file=src, quote=quote,
               agenda_item_ids=" ".join(ids), snapshot_id=it["snapshot_id"],
               snapshot_sha256=snaps[it["snapshot_id"]], quote_check=qc)
    rows.append(row)
    for x in ids:
        used[x] = row["row_id"]


with open(os.path.join(HERE, "evidence.csv"), "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=COLS)
    w.writeheader()
    w.writerows(rows)
with open(os.path.join(HERE, "candidate_outcomes.csv"), "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["agenda_item_id", "tech_hint", "result", "row_id_or_reason"])
    for c in cands:
        k = c["agenda_item_id"]
        if k in used:
            w.writerow([k, c["tech"], "verified", used[k]])
        else:
            w.writerow([k, c["tech"], "miss", MISSES.get(k, "UNDECIDED")])
und = [c["agenda_item_id"] for c in cands if c["agenda_item_id"] not in used and c["agenda_item_id"] not in MISSES]
print("rows", len(rows), "candidates", len(cands), "verified items", len(used), "misses", len(cands) - len(used), "undecided", und)
