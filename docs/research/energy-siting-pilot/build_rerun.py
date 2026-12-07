"""Re-run after the 2026 backfill (2026-12-03): append the new evidence rows to evidence.csv and
the new candidates to candidate_outcomes.csv, and write rerun_triage.csv (a decision for every new
keyword hit). The 81 rows build.py wrote, and its 100 candidates, pass through byte for byte.

New hits = the pilot's title keyword query (README "Re-run") over the live index, minus items first
seen before the pilot's read. Every decision below was made by reading the title, and for kept
items the stored platform answer; no LLM was used. Each quote is re-found word for word in the
stored platform answer (the snapshot whose sha256 is in snapshot_sha256.csv) or the build stops.

usage: REDACT_FILE=names.txt python3 -I build_rerun.py SNAPSHOT_DIR
REDACT_FILE lists private persons' names (one per line) printed in the new items. It is kept
outside the repo; any name found in a new row is replaced with "[name removed]"."""
import csv, html, io, json, os, re, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SNAPDIR = sys.argv[1]
NAMES = [n.strip() for n in open(os.environ["REDACT_FILE"], encoding="utf-8") if n.strip()]
FIRST_NEW = 82  # es-0082: the first row of the re-run

items = {r["agenda_item_id"]: r for r in csv.DictReader(open(os.path.join(HERE, "d1_items_rerun.csv"), encoding="utf-8"))}
govs = {g["gov_id"]: g for g in csv.DictReader(open(os.path.join(HERE, "d1_governments_rerun.csv"), encoding="utf-8"))}
snaps = {r["snapshot_id"]: r for r in csv.DictReader(open(os.path.join(HERE, "snapshot_sha256.csv"), encoding="utf-8"))}
hits = [l.strip() for l in open(os.path.join(HERE, "rerun_hits.txt"), encoding="utf-8") if l.strip()]


def strip(s):
    s = re.sub(r"<[^>]+>", " ", s or "")
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def canon(s):
    s = strip(s)
    for a, b in (("’", "'"), ("“", '"'), ("”", '"'), ("–", "-"), ("—", "-"), ("​", "")):
        s = s.replace(a, b)
    return re.sub(r"\s+", " ", s).strip().lower()


# Items whose matter is already an evidence row of the first pass (same matter, another meeting).
REPEATS = {
    "777032": "es-0052", "778620": "es-0052",  # Buffalo: opposition to wind turbines in Lake Erie
    "780177": "es-0054",  # De Witt: Teall BESS, PB-886-26
    "768245": "es-0058",  # Manlius: 'Battery Storage Facility - Update'
    "788846": "es-0010",  # Marion Co: RLR thermal power plant SUP, continued to 2026-11-30
    "852356": "es-0077",  # James City Co: ORD-26-0011
    "890275": "es-0032", "891219": "es-0032", "891801": "es-0032",  # Kansas City: Nashua substation rezoning
}

# Hits not kept, read and set aside. Anything not listed falls under DROP_DEFAULT.
DROP_DEFAULT = ("out_of_scope: not a siting action (municipal procurement or operations, rooftop or accessory "
                "systems, rates, franchises, tax compliance, or an unrelated item that matched a keyword)")
DROPS = {
    **{k: "out_of_scope: emergency response to the Moss Landing BESS fire, not a siting action" for k in
       ("753713", "755727", "755739", "757063", "757538", "760013", "760523", "767329", "770052", "776834", "776855", "780492")},
    **{k: "out_of_scope: AEP Texas mobile emergency generation rider (rate case)" for k in ("605775", "608716", "613834", "617579")},
    **{k: "out_of_scope: roof-mounted wind systems (accessory use, as in the first pass)" for k in ("646229", "646288")},
    **{k: "out_of_scope: data center zoning; substations named only as data center equipment" for k in ("646227", "646350")},
    **{k: "out_of_scope: accessory or residential solar / energy storage rules" for k in
       ("567218", "567578", "567579", "567646", "661340", "757720", "758551", "668906", "669144", "648710", "648722", "648723",
        "648819", "648836", "648861", "648976", "649022", "649046", "649047", "649048", "649049", "649050", "649051", "649052",
        "649053", "649054", "649055", "649056", "649057")},
    "879650": "out_of_scope: produced-water pipeline (as in the first pass)",
    **{k: "false_positive: 'Bess' or 'Solar' in a person's, street, company or subdivision name" for k in
       ("560812", "567320", "567322", "653252", "653253", "653271", "653350", "653351", "689618", "702730", "714584", "723535",
        "767192", "784055", "784562", "806688", "877817", "895972", "901472", "904504", "666088", "667524", "639843", "641468",
        "641999", "829106", "830354", "831011", "831469", "882253", "882262", "882667", "554192", "554252", "554294")},
    "683676": "not_confirmable: executive session on 'a potential agreement with AES Solar'; the record does not say what for",
    "684054": "out_of_scope: executive session on a county solar purchase agreement (procurement)",
    "892115": "not_confirmable: 'Wind Turbine Removal Agreement' with no further text",
    "736064": "not_confirmable: subcommittee heading with no item text",
    "735421": "not_confirmable: 'Grand Tower Power Plant Update' with no further text",
    "775293": "not_confirmable: 'Solar Energy Production' with no further text",
}

# One entry per new evidence row (fields as in build.py). key = the item whose text is quoted (the row's
# date and meeting); also = other appearances of the same matter. quote omitted = the item's own title
# from the stored answer, trimmed to 250 characters on a word boundary.
R = [
 # --- CA ---
 dict(key="538730", tech="bess", cls="other", item="Planning Commission heard an appeal of a determination that a battery energy storage system facility is similar to a use the zoning code permits (two sites, E. Franklin Ave and East End Ave; DOS-000687-2025, appeal APL-000002-2026)", project="Enersmart Storage LLC", outcome="not in platform answer", quote="A request to determine that a Battery Energy Storage System (BESS) Facility is similar to a use permitted by the Pomona Zoning and Development Code."),
 dict(key="539228", tech="solar", cls="other", item="Council agenda: 35-year license agreement letting Bluepath Solar JCC Pomona LLC install electrical conduits on West Seventh Street (Resolution 2026-79)", project="Bluepath Solar JCC Pomona LLC", outcome="not in platform answer"),
 dict(key="557009", tech="bess", cls="other", item="Council heard an appeal of the Planning Commission's denial of the Dirac BESS project; action recorded as approved (the platform answer does not say whether the appeal was upheld)", project="Dirac BESS", outcome="approved (as recorded)"),
 dict(key="588618", tech="mixed", cls="in_progress", item="Airport Advisory Commission received a presentation on the proposed Allium Solar and Energy Storage System project north of the municipal airport", project="Allium Solar and Energy Storage System", outcome="presentation (no action)", quote="RECEIVE A PRESENTATION ON THE PROPOSED ALLIUM SOLAR AND ENERGY STORAGE SYSTEM PROJECT LOCATED NORTH OF THE HOLLISTER MUNICIPAL AIRPORT"),
 dict(key="685719", tech="bess", cls="moratorium_proposed", item="Council agenda: proposed 45-day urgency moratorium (Urgency Ordinance 1526) on the approval, establishment or operation of BESS facilities", duration="45 days", outcome="not in platform answer"),
 dict(key="686344", tech="bess", cls="extension", item="Council agenda: proposed extension of the moratorium on BESS facilities", outcome="not in platform answer"),
 dict(key="688450", tech="bess", cls="moratorium_proposed", item="Council: interim urgency ordinance for a 45-day moratorium on new land use applications for free-standing data centers and grid-scale BESS (action recorded as 'Direct')", duration="45 days", outcome="Direct (passed)"),
 dict(key="688705", tech="bess", cls="moratorium_proposed", item="Council: adoption of an interim ordinance for a 45-day moratorium on new land use applications for free-standing data centers and grid-scale BESS (action recorded as 'Direct')", duration="45 days", outcome="Direct (passed)"),
 dict(key="700684", tech="bess", cls="approved", item="Board approved a 35-year reclamation agreement with CalPeak Power Panoche and Midway BESS implementing the conditions of CUP 3800 and 3801 for two battery energy storage facilities on about 25.4 acres near Mendota", project="CalPeak Power Panoche, LLC and Midway BESS, LLC", acres="25.4", outcome="approved (consent)"),
 # --- AK ---
 dict(key="551436", also=["551355"], tech="pipeline", cls="other", item="Assembly adopted a resolution supporting a payment in lieu of taxes for the pipeline infrastructure of the Alaska LNG (AKLNG) project (RS 26-009)", project="Alaska Natural Gas (AKLNG) Project", outcome="adopted"),
 dict(key="580034", tech="transmission", cls="approved", item="Planning Commission approved a conditional use permit (PC Resolution 2025-34) to replace transmission line poles between Cooper Landing and Sterling in the Jean Creek habitat protection district", project="Chugach Electric Association", outcome="approved", quote="Request: Replacing transmission line poles between Cooper Landing & Sterling within the Habitat Protection District of Jean Creek"),
 # --- CO ---
 dict(key="667060", tech="bess", cls="extension", item="Board: resolution continuing the temporary moratorium on applications for battery energy storage systems", outcome="not in platform answer"),
 dict(key="668713", tech="bess", cls="rules", item="Board: resolution adopting land use code amendments for BESS and repealing moratorium resolutions 2025-R-43 and 2026-R-06", outcome="not in platform answer"),
 dict(key="676719", tech="transmission", cls="other", item="Commissioners' land use agenda: finding of no significant impact (FONSI, 2026-02-09) for a 2.6-mile 345 kV gen-tie connecting the Highland Solar I solar and battery project to Xcel's Sandstone substation", project="NextEra Energy (Highland Solar I, LLC)", outcome="FONSI determination reported", quote="FONSI Determination on February 9, 2026 for a Finding of No Significant Impact (FONSI) to construct a new 345-kV transmission line (gen-tie) to interconnect the Highland Solar I, LLC Solar and Battery Energy system to the Xcel Energy Sandstone substation"),
 dict(key="676720", tech="solar", cls="approved", item="Commissioners approved a 1041 permit (SLI-25-2) for the 3.0 MW Waxwing Solar Project on about 18 acres near Baculite Mesa Road", project="My Sunshare (Waxwing Solar Project)", mw="3", acres="18", outcome="approved", quote="Applicants request 1041 Permit approval to construct a 3.0 MW solar project on approximately 18 acres of land"),
 dict(key="677442", also=["677443"], tech="bess", cls="approved", item="Commissioners approved a stormwater facility maintenance agreement with Village BESS I LLC and accepted its stormwater easement and right-of-way", project="Village BESS I LLC", outcome="approved"),
 dict(key="677447", tech="solar", cls="rules", item="Commissioners adopted a resolution setting road use fees for county roads used to build solar fields, other power infrastructure or other large developments, with a road use agreement", outcome="approved"),
 dict(key="678342", tech="solar", cls="approved", item="Commissioners approved 1041 permits for Enfinity Global's Sirius Solar Energy Facility (SLI-24-9) and Seal Solar Energy Facility (SLI-24-11), Boone area", project="Enfinity Global, LLC", outcome="approved", quote="Applicants request 1041 Permit approval to construct a major facility of a public utility for the Sirius Solar Energy Facility."),
 dict(key="678344", tech="transmission", cls="other", item="Commissioners' land use agenda: finding of no significant impact (FONSI, 2026-04-17) for the Honors Energy 115 kV overhead gen-tie line", project="Honors Energy", outcome="FONSI determination reported", quote="FONSI Determination on April 17, 2026, for a Finding of No Significant Impact (FONSI) to interconnect the Solar Project facility to the existing electrical grid via a gen-tie. The Gen-tie Line will operate at 115 kilovolts (kV)"),
 dict(key="680891", tech="mixed", cls="approved", item="Commissioners approved the 1041 permit (SLI-25-1) for Buffalo Bur Solar: a 540 MW solar PV facility and BESS of up to 1,200 MW on about 2,750 acres north of Boone", project="NextEra Energy Resources, LLC (Buffalo Bur Solar)", mw="540", acres="2750", outcome="approved", quote="The applicant is requesting approval to construct, operate, and maintain a 540-megawatt (MW) utility-scale solar photovoltaic facility and a battery energy storage system (BESS) with up to 1,200 MW of storage capacity"),
 dict(key="680893", tech="solar", cls="approved", item="Commissioners adopted a resolution confirming the continued validity of 1041 Permit 2014-003 for the Stagecoach Solar Project, with updated conditions of approval", project="Stagecoach Solar, LLC", outcome="approved", quote="consider a Resolution confirming the continued validity of 1041 Permit No. 2014-003 (Stagecoach Solar Project), acknowledging that Stagecoach Solar, LLC remains the permittee"),
 dict(key="682872", tech="mixed", cls="extension", item="Commissioners approved a second 24-month extension (through 2030-06-14) of the 1041 permit for a 198 MW solar PV facility with battery storage on about 1,390 acres south of Vineland (SLI-22-11)", project="Honors Energy, LLC", mw="198", acres="1390", duration="24 months", outcome="approved", quote="construct and operate a 198-megawatt, photovoltaic (PV) solar generation facility with battery storage in Pueblo County, Colorado."),
 dict(key="684006", also=["684007"], tech="solar", cls="approved", item="Commissioners approved a stormwater facility maintenance agreement with Highland Solar I, LLC and accepted its drainage easement and right-of-way", project="Highland Solar I, LLC", outcome="approved"),
 dict(key="864658", tech="solar", cls="approved", item="Commissioners approved a warranty deed for right-of-way for the USS Calico and USS Raptor solar projects at Hampden Ave and S Gun Club Rd", project="USS Calico and USS Raptor Solar Projects", outcome="approved"),
 dict(key="866627", tech="transmission", cls="approved", item="Commissioners adopted the 1041 (areas and activities of state interest) decision ASI25-001 for Colorado's Power Pathway 345 kV transmission line", project="Colorado's Power Pathway", outcome="adopted"),
 dict(key="866999", tech="transmission", cls="approved", item="Commissioners approved easements for an electric transmission line and temporary access for Colorado's Power Pathway", project="Colorado's Power Pathway", outcome="approved"),
 dict(key="869459", tech="bess", cls="approved", item="Planning Commission accepted the location and extent review of CORE battery storage at 495 Dawson Trails Blvd (LE2026-003)", project="CORE", outcome="accepted"),
 dict(key="871144", tech="generation", cls="in_progress", item="Planning Commission: location and extent review of the Trinity substation and peaking facility (LE2026-009)", outcome="not in platform answer"),
 # --- FL ---
 dict(key="575626", tech="transmission", cls="approved", item="Council approved four grants of easement and an assignment of easement to Duke Energy Florida for Duke's 230 kV transmission line project", project="Duke Energy Florida", outcome="approved"),
 dict(key="644849", tech="solar", cls="approved", item="Board adopted a resolution on the FPL Prairie Creek Solar Energy Facility expansion (SITE-0161-2025)", project="FPL", outcome="adopted"),
 dict(key="644850", tech="solar", cls="approved", item="Board adopted a resolution on the FPL Valencia Solar Energy Facility (SITE-0163-2025)", project="FPL", outcome="adopted"),
 dict(key="644851", tech="solar", cls="approved", item="Board adopted a resolution on the FPL Dove Solar Energy Facility (SITE-0164-2025)", project="FPL", outcome="adopted"),
 dict(key="644894", tech="substation", cls="approved", item="Board adopted a resolution on the FPL Bickett Substation development plan (SITE-0172-2025)", project="FPL", outcome="adopted"),
 dict(key="722288", also=["721316"], tech="solar", cls="rules", item="Board: ordinance amending the Land Development Code to add floating solar facilities as a land use (hearings 01-27 and 02-24)", outcome="not in platform answer"),
 dict(key="725203", tech="solar", cls="rules", item="Board: resolution adding site and improvement plan requirements for floating solar facilities to the Administrative Code for Land Development (to comply with F.S. 163.32051)", outcome="not in platform answer"),
 dict(key="786250", also=["785979"], tech="substation", cls="in_progress", item="Development Review Committee: major site plan for SECO Energy's Belleview substation, with a sidewalk waiver request", project="SECO Energy, Inc.", outcome="not in platform answer"),
 dict(key="786114", tech="transmission", cls="other", item="Board agenda: aerial easement to Duke Energy Florida for modifying the transmission system between the Ross Prairie and Shaw substations ($40,000 revenue)", project="Duke Energy Florida", outcome="not in platform answer"),
 # --- GA ---
 dict(key="788691", tech="mixed", cls="extension", item="Board extended by 100 days the moratorium on applications and permits for data centers, battery energy storage systems and solar power farms", duration="100 days", outcome="approved", quote="Resolution Extending a Moratorium for an Additional One Hundred Days of the Establishment of Acceptance of Applications, the Issuance of Land Disturbance Permits, and the Issuance of Other Permits for Development of Any Data Center, Battery Energy Storage System, and Solar Power Farms"),
 dict(key="789332", tech="mixed", cls="extension", item="Board extended by another 100 days the moratorium on applications and permits for data centers, battery energy storage systems and solar power farms", duration="100 days", outcome="approved", quote="Resolution Extending a Moratorium for an Additional One Hundred Days"),
 dict(key="789220", also=["789268", "789454"], tech="solar", cls="moratorium_proposed", item="Board: resolution imposing a short-term moratorium on new solar farm permit applications in unincorporated Grady County, with a public hearing on 01-22", outcome="not in platform answer"),
 dict(key="789770", tech="solar", cls="extension", item="Board: resolution to extend the moratorium on solar farm permits", outcome="not in platform answer"),
 dict(key="792372", tech="solar", cls="extension", item="Board: continuation of the moratorium on solar farm permits", outcome="not in platform answer"),
 dict(key="792806", also=["792643", "792801"], tech="solar", cls="rules", item="Board: public hearing and vote on changes to the solar farm ordinance", outcome="not in platform answer"),
 # --- IA ---
 dict(key="832734", also=["832221", "832222", "832368"], tech="generation", cls="in_progress", item="Board of Supervisors: public hearing and three considerations of rezoning about 393 acres at 3277 DAEC Road from agricultural to Exclusive Use-Two (nuclear energy generating facility and nuclear waste storage)", acres="393", outcome="not in platform answer"),
 dict(key="832731", also=["832611"], tech="transmission", cls="other", item="Board of Supervisors: road use agreement with ITC Midwest for construction of a transmission line (January)", project="ITC Midwest LLC", outcome="not in platform answer"),
 dict(key="838714", also=["838441"], tech="transmission", cls="other", item="Board of Supervisors: road use agreement with ITC Midwest for construction of a transmission line (April)", project="ITC Midwest LLC", outcome="not in platform answer"),
 dict(key="832936", also=["834527"], tech="gas", cls="rules", item="Planning & Zoning Commission reviewed PA26-0002: adding gas-fired electric generating facilities as an allowed use in the Exclusive Use-Two district", outcome="not in platform answer"),
 dict(key="836975", also=["836348", "836349", "836551", "836785", "832970", "834696", "834989"], tech="gas", cls="rules", item="Board of Supervisors: public hearing and four considerations of an ordinance on gas-fired electric generating facilities and their siting in the Exclusive Use-Two district", outcome="not in platform answer"),
 dict(key="842729", tech="solar", cls="other", item="Board of Supervisors: resolution vacating a recorded utility easement in Coggon for construction of the Coggon Solar LLC project", project="Coggon Solar LLC", outcome="not in platform answer"),
 # --- ID ---
 dict(key="608611", also=["609343"], tech="substation", cls="in_progress", item="Board of County Commissioners: public hearing (03-09) and action item (03-23) on Fall River Electric's first special use permit application for the Midway substation", project="Fall River Electric", outcome="not in platform answer (the co-op later resubmitted)", quote="Fall River Electric Special Use Permit – Substation"),
 dict(key="606532", tech="substation", cls="in_progress", item="Planning and Zoning Commission public hearing on Fall River Electric's resubmitted special use permit for the Midway substation, next to a BPA transmission line", project="Fall River Electric", outcome="not in platform answer", quote="Fall River Electric, a not-for-profit cooperative is resubmitting for an SUP on property it has secured adjacent to Bonneville Power Administration's transmission line"),
 # --- IL ---
 dict(key="734853", tech="solar", cls="approved", item="Council approved (consent) an easement across Constitution Trail for Ameren to interconnect a solar development at 2405 W. Washington St", project="Ameren", outcome="approved (consent)"),
 dict(key="734854", tech="solar", cls="approved", item="Council approved (consent) a $25,000 road use agreement with Copperleaf Solar, LLC for Bloomington Heights Road", project="Copperleaf Solar, LLC", outcome="approved (consent)"),
 dict(key="737809", tech="solar", cls="approved", item="Council approved (consent) rescinding the final plat of the Bloomington Township Solar 1 subdivision and approving the final plat of the Stringtown Solar subdivision", outcome="approved (consent)"),
 dict(key="735135", tech="bess", cls="rules", item="Development Committee approved sending text amendments T-2-2026 (energy storage system zoning, to comply with Public Act 104-0458) to a Zoning Board of Appeals hearing", outcome="approved"),
 dict(key="738601", also=["737815"], tech="bess", cls="rules", item="County Board approved zoning text amendment T-2-26 on energy storage systems to comply with state law (committee approval 09-01)", outcome="approved"),
 dict(key="740254", tech="solar", cls="in_progress", item="County Board agenda: consider and vote on siting applications of Jackson Solar 2, LLC for a commercial solar energy facility", project="Jackson Solar 2, LLC", outcome="not in platform answer"),
 dict(key="745428", tech="mixed", cls="rules", item="Legislative and Public Safety Committee: consideration of a solar, wind and battery storage ordinance", outcome="not in platform answer"),
 # --- KS ---
 dict(key="891031", also=["890853", "890912"], tech="substation", cls="approved", item="Commission approved a commercial lease agreement for the new Aggieville substation (03-30, after 03-12 and 03-19 agendas)", outcome="approved"),
 dict(key="891736", tech="bess", cls="moratorium_proposed", item="Commission agenda: data center and BESS moratorium (a motion passed; its text is not in the platform answer)", outcome="motion passed (text not in platform answer)"),
 dict(key="891239", also=["891557", "892122", "892899", "893210"], tech="bess", cls="rules", item="Commission discussions and work sessions on data centers and battery energy storage systems (April to August)", outcome="discussion"),
 # --- MA ---
 dict(key="648999", tech="substation", cls="other", item="Town Council agenda: National Grid Bridgewater substation update", project="National Grid", outcome="update item"),
 dict(key="651128", tech="solar", cls="in_progress", item="Developer community meeting on the Gore Place agrivoltaics project: solar panels on about 3.5 of 10 acres, also used as sheep pasture", project="Gore Place Agrivoltaics", acres="3.5", outcome="community meeting", quote="The first phase will include installing solar panels on roughly 3 ½ acres on the southern portion of the parcel."),
 # --- MD ---
 dict(key="885650", also=["884916"], tech="solar", cls="in_progress", item="Planning Commission decisions on the preliminary (01-08) and final (03-05) site plans for Edmonds Creek Solar (25-31), 12206 Galena Road, Massey", project="Treeline Harvesting LLC/Halo Warwick, LLC (Edmonds Creek Solar)", outcome="not in platform answer"),
 dict(key="884918", tech="solar", cls="in_progress", item="Planning Commission review of concept site plan 25-67, utility-scale solar, 23548 Chestertown Road (MD American Kestrel LLC)", project="MD American Kestrel LLC", outcome="not in platform answer", quote="MD American Kestrel LLC – Concept Site Plan – Utility Scale Solar"),
 dict(key="884919", tech="solar", cls="in_progress", item="Planning Commission review of concept site plan 25-68, utility-scale solar, Edesville Road (Halo Rock Hall Property LLC)", project="Halo Rock Hall Property LLC", outcome="not in platform answer"),
 dict(key="885128", tech="solar", cls="other", item="Planning director's preliminary report on the state CPCN application of OneEnergy Development for a 4 MW utility-scale solar energy system", project="OneEnergy Development, LLC", mw="4", outcome="report", quote="Preliminary Report for the CPCN Application of OneEnergy Development, LLC Project for the Installation of a 4 MW Utility-Scale Solar Energy System"),
 dict(key="885518", tech="solar", cls="other", item="Commissioners' agenda carried the notice of the state CPCN application of Herman Highway Solar 1 (PSC Case 9817), Kennedyville", project="Herman Highway Solar 1", outcome="notice"),
 dict(key="887518", also=["885649"], tech="solar", cls="in_progress", item="Planning Commission decisions on the preliminary (03-05) and final (05-07) site plans for Chinquapin Solar (25-28), Chinquapin Road, Worton", project="Halo Worton, LLC (Chinquapin Solar)", outcome="not in platform answer"),
 dict(key="885651", tech="solar", cls="in_progress", item="Planning Commission decision on preliminary and final site plan 25-48, utility-scale solar, 10066 Peacock Corner Road, Millington (TPE MD KE51)", project="TPE MD KE51", outcome="not in platform answer", quote="Preliminary and Final Site Plan – Utility Scale Solar Facility 10066 Peacock Corner Road, Millington"),
 dict(key="886249", tech="solar", cls="in_progress", item="Planning Commission decision on the final major site plan 24-17 for a utility-scale solar energy system, 9425 Fairlee Road (MDL 153 Mason Solar)", project="MDL 153 Mason Solar, LLC", outcome="not in platform answer"),
 dict(key="886250", tech="solar", cls="in_progress", item="Planning Commission review of concept major site plan 26-05, utility-scale solar, 10236 Worton Road (Chestertown Community Energy Initiative)", project="Chestertown Community Energy Initiative, LLC", outcome="not in platform answer"),
 dict(key="889636", tech="solar", cls="in_progress", item="Planning Commission decision on preliminary site plan 26-05, utility-scale solar, 10263 Worton Rd (Chestertown Community Energy Initiative)", project="Chestertown Community Energy Initiative, LLC", outcome="not in platform answer", quote="Preliminary Site Plan – Utility Scale Solar 10263 Worton Rd, Chestertown"),
 dict(key="887323", also=["888366"], tech="solar", cls="other", item="Commissioners and Planning Commission: utility-scale solar site plan review process", outcome="discussion", quote="Utility-scale Solar Site Plan Review Process"),
 dict(key="887595", tech="solar", cls="other", item="Commissioners: assumption of the surety liability bond riders for Morgnec Road Solar, LLC", project="Morgnec Road Solar, LLC", outcome="not in platform answer", quote="Morgnec Road Solar, LLC Assumption of the Surety Liability Bond Riders"),
 dict(key="889263", tech="solar", cls="in_progress", item="Commissioners' agenda: TurningPoint Energy proposed community solar project", project="TurningPoint Energy", outcome="not in platform answer"),
 dict(key="889462", tech="solar", cls="other", item="Commissioners: report on the county's comments on the Power Plant Research Program's proposed standard siting and design requirements for distributed generation CPCNs", outcome="report"),
 dict(key="889529", also=["889779"], tech="solar", cls="other", item="Commissioners' agendas (08-25 and 09-15) carried Maryland PSC notices of a proposed solar project in Kent County", outcome="notice"),
 # --- MI ---
 dict(key="709184", tech="mixed", cls="moratorium_proposed", item="Township Board: resolution imposing a 365-day moratorium on wind and solar generation, data storage centers and battery storage systems", duration="365 days", outcome="not in platform answer"),
 dict(key="716481", tech="bess", cls="other", item="Board agenda: funding request for a public forum on data center and battery energy storage sites", outcome="not in platform answer"),
 dict(key="895615", tech="solar", cls="in_progress", item="Board agenda: consideration of the Otisville Solar Project", project="Otisville Solar Project", outcome="not in platform answer"),
 # --- MN ---
 dict(key="559407", tech="substation", cls="approved", item="Planning Commission approved a special use permit for an electric substation at 507-511 W College St (PLSUP-2605-0007)", project="Minnesota Power", outcome="approved"),
 dict(key="662288", tech="solar", cls="other", item="Council agenda: stormwater maintenance agreement with SunVest Solar", project="SunVest Solar", outcome="not in platform answer"),
 dict(key="757045", tech="solar", cls="other", item="Commissioners: update on the Horseshoe Solar project near Hayward", project="Arevon (Horseshoe Solar)", outcome="update item"),
 dict(key="757789", tech="wind", cls="other", item="Commissioners: update on the Bent Tree North Wind Farm expansion project", project="Alliant Energy", outcome="update item", quote="Bent Tree North Wind Farm Expansion Project Update"),
 dict(key="758648", tech="solar", cls="other", item="County Board: signatures for an MVP Solar decommissioning agreement (recorded without a pass/fail result)", project="MVP Solar", outcome="motion recorded without result"),
 dict(key="763159", tech="transmission", cls="opposition_resolution", item="Council agenda: approve filing a complaint with the Public Utilities Commission on the Mississippi River to Mankato 345 kV transmission line route permit", outcome="not in platform answer"),
 dict(key="772429", tech="substation", cls="in_progress", item="Planning Commission: conditional use permit for Connexus Energy to upgrade the existing substation on Centerville Road", project="Connexus Energy", outcome="not in platform answer"),
 dict(key="773062", tech="substation", cls="in_progress", item="Town Board: conditional use permit for Connexus Energy to upgrade the existing substation on Centerville Road", project="Connexus Energy", outcome="not in platform answer"),
 # --- MO ---
 dict(key="544583", also=["544586", "544621"], tech="transmission", cls="other", item="City Council and Water and Light Advisory Board agendas (same day): 'Transmission Line Discussion', open to the public", outcome="filed"),
 dict(key="545608", tech="transmission", cls="other", item="Water and Light Advisory Board: draft transmission line communication plan", outcome="not in platform answer"),
 dict(key="546291", also=["546032"], tech="transmission", cls="approved", item="Council passed an ordinance (B126-26) authorizing an easement agreement with Ameren Missouri for rerouting the city's Overton Substation 161 kV transmission line to the new Cooper Substation", project="Ameren Missouri", outcome="passed"),
 dict(key="552745", tech="bess", cls="other", item="Council presentation: conceptual economic development incentive request for a battery energy storage system at 501 NE Strother Road", project="SMT Energy", outcome="presented"),
 dict(key="747332", also=["743453", "744352", "744688", "744802", "745189", "745323", "745648", "745811", "745931", "746555", "746592", "746939", "747326"], tech="bess", cls="moratorium_adopted", item="County Legislature adopted an ordinance imposing a 180-day moratorium on processing data center and BESS land use applications (introduced 04-06, perfected and approved as amended 06-08, adopted 06-22)", duration="180 days", outcome="adopted"),
 # --- MS ---
 dict(key="872816", also=["872028"], tech="bess", cls="in_progress", item="Board of Aldermen: public hearing and consideration of a conditional use permit (Case 26-002) for a BESS facility by Black Mountain Energy Storage II", project="Black Mountain Energy Storage II, LLC", outcome="not in platform answer"),
 # --- NC ---
 dict(key="812864", also=["814967"], tech="substation", cls="other", item="Council: condemnation to acquire property for an electric power substation, and a capital project budget ordinance for the acquisition (07-14)", outcome="not in platform answer"),
 dict(key="811407", tech="solar", cls="other", item="Board closed session (attorney-client privilege) on Solar Pines", project="Solar Pines", outcome="closed session"),
 # --- NM ---
 dict(key="878641", tech="bess", cls="other", item="Commission agenda: resolution on proposed industrial revenue bonds for the Cinco Energy Storage, LLC project", project="Cinco Energy Storage, LLC", outcome="not in platform answer", quote="relating to the proposed Industrial Revenue Bonds, Cinco Energy Storage, LLC Project."),
 dict(key="878642", tech="bess", cls="other", item="Commission agenda: resolution on proposed industrial revenue bonds for the Four Suns Energy Storage, LLC project (before the bond ordinance in the first pass)", project="Four Suns Energy Storage, LLC", outcome="not in platform answer", quote="relating to the proposed Industrial Revenue Bonds, Four Suns Energy Storage, LLC Project."),
 dict(key="881035", tech="pipeline", cls="in_progress", item="Council: permit application of Kinetik New Mexico Gas Gathering for a 24-inch natural gas gathering pipeline (Fred Gabagool Pipeline Project)", project="Kinetik New Mexico Gas Gathering LLC", outcome="not in platform answer"),
 dict(key="882498", tech="pipeline", cls="in_progress", item="Council: permit application of Enterprise Field Services for a 20-inch gas gathering pipeline (Maverik Lateral to Milagro)", project="Enterprise Field Services LLC", outcome="not in platform answer"),
 dict(key="883181", also=["882499", "883125"], tech="pipeline", cls="in_progress", item="Council and Board of Water and Sewer Commissioners: permit for Plains Oryx Delaware Oil Transport to build and operate a 6-inch crude oil pipeline (Water Buffalo Oil Pipeline) in the wellhead protection area", project="Plains Oryx Delaware Oil Transport LLC", outcome="not in platform answer"),
 dict(key="883678", tech="pipeline", cls="in_progress", item="Council: permit application of Kinetik NM Gas Gathering for a 4-inch gas pipeline (Bedrock Residue Fuel Line) on East Greene Street", project="Kinetik NM Gas Gathering, LLC", outcome="not in platform answer"),
 # --- NY ---
 dict(key="562618", also=["562588"], tech="mixed", cls="other", item="County Legislature adopted a contract with an engineering consultant for technical review of the Town Line Solar and Battery Storage Project", project="Town Line Solar and Battery Storage Project", outcome="adopted"),
 dict(key="763773", also=["762173"], tech="bess", cls="extension", item="Town Board scheduled public hearings (for 03-03, then 03-19) on Proposed Local Law 2-2026 extending the moratorium on battery energy storage systems", outcome="hearing scheduled"),
 dict(key="767033", also=["765266", "765941"], tech="bess", cls="extension", item="Town Board adopted Local Law 8-2026 (heard as Proposed Local Law 7-2026 on 04-23) extending the moratorium on battery energy storage systems", outcome="adopted"),
 dict(key="762515", tech="solar", cls="approved", item="Town Board waived site plan requirements and building fees for a solar project at the Lawrence Aviation site, Port Jefferson Station", outcome="adopted"),
 dict(key="771667", tech="solar", cls="other", item="Town Board agenda: substitution of the decommissioning plan surety bond for Shoreham Solar Commons, LLC", project="Shoreham Solar Commons, LLC", outcome="not in platform answer"),
 dict(key="771688", tech="solar", cls="other", item="Town Board amended its 2021 resolution on a payment-in-lieu-of-taxes and settlement agreement with HR Associates LLC (Middle Island Solar Farm LLC)", project="Middle Island Solar Farm LLC", outcome="adopted"),
 dict(key="766534", also=["765220"], tech="bess", cls="moratorium_adopted", item="Town Board set a public hearing (05-27) and adopted (07-08) Local Law 2026-3 imposing a 6-month moratorium on battery energy storage systems", duration="6 months", outcome="adopted"),
 dict(key="769923", tech="substation", cls="approved", item="Town Board authorized signing the MS4 stormwater pollution prevention plan acceptance for the Orange & Rockland substation on Forest Street", project="Orange & Rockland Utilities", outcome="approved"),
 dict(key="773571", tech="substation", cls="in_progress", item="Planning Board: Orange & Rockland Utilities Forest Avenue substation (0237-2025)", project="Orange & Rockland Utilities, Inc.", outcome="not in platform answer"),
 dict(key="777425", also=["777258"], tech="mixed", cls="extension", item="Planning and Development Committee (08-03) and Common Council (08-10): extension of the renewable energy system moratorium (council result recorded without pass/fail)", outcome="motion recorded without result"),
 dict(key="779121", also=["777806", "777959", "778151", "778021"], tech="bess", cls="rules", item="Town Board public hearing on a BESS local law (draft referred to the county planning board in May; hearing set 05-26)", outcome="public hearing"),
 dict(key="780372", tech="bess", cls="in_progress", item="Planning Board: 6400 Collamer BESS, 6400 Collamer Rd (PB-889-26)", project="6400 Collamer BESS", outcome="under review"),
 dict(key="780349", also=["780015"], tech="mixed", cls="moratorium_proposed", item="County Planning Board reviewed the Town of West Bloomfield's local law for a six-month moratorium on large-scale solar and battery energy storage systems (referral 41-2026)", duration="6 months", outcome="referral retained"),
 dict(key="782257", also=["781817", "781818", "782258"], tech="solar", cls="in_progress", item="County Planning Board reviewed a special use permit and site plan referral for a large-scale solar energy system on US Route 20A (79-2026)", outcome="referral retained"),
 dict(key="782264", also=["781824", "781825", "782265"], tech="solar", cls="in_progress", item="County Planning Board reviewed a special use permit and site plan amendment for a 4.43 MW AC solar facility on a 34.93-acre parcel, Main St, Fishers (83-2026)", mw="4.43", acres="34.93", outcome="referral retained"),
 dict(key="783110", also=["782886", "782887", "783111"], tech="solar", cls="in_progress", item="County Planning Board reviewed a special use permit and site plan for a 4.72 MW AC large-scale solar energy system, 4494 Mount Payne Road (91-2026)", mw="4.72", outcome="referral retained"),
 dict(key="783590", also=["783451", "783452", "783591"], tech="solar", cls="in_progress", item="County Planning Board reviewed a special use permit and site plan for a 3.6 MW AC large-scale solar energy system, 5601 State Route 96 (102-2026)", mw="3.6", outcome="referral retained"),
 dict(key="783602", also=["783462", "783463", "783601"], tech="solar", cls="rules", item="County Planning Board technical review of a Village of Manchester local law adding solar energy system regulations (110-2026)", outcome="referral retained"),
 dict(key="785453", also=["785084"], tech="bess", cls="rules", item="County Planning Board reviewed a Town of Geneva local law adopting a battery energy storage system code (134-2026)", outcome="referral retained"),
 dict(key="785454", also=["785085"], tech="solar", cls="rules", item="County Planning Board reviewed a Town of Geneva local law amending its solar energy system provisions (135-2026)", outcome="approved"),
 dict(key="785467", also=["785098"], tech="solar", cls="rules", item="County Planning Board reviewed a town local law repealing its 2019 Solar Energy Local Law and replacing it with a new Solar Energy Systems chapter (144-2026)", outcome="approved"),
 # --- SC ---
 dict(key="824947", also=["823854", "824109"], tech="substation", cls="approved", item="County Council approved on three readings a major modification of the Crescent Allison Creek development agreement allowing an electrical substation on a Duke Energy Carolinas parcel", project="Duke Energy Carolinas", outcome="approved"),
 dict(key="824568", tech="substation", cls="approved", item="Planning Commission recommended the third modification of the development agreement to allow an electrical substation (tax map 488-00-00-126)", project="Duke Energy Carolinas", outcome="approved (recommendation)"),
 # --- TN ---
 dict(key="813881", also=["813464", "813465"], tech="solar", cls="rules", item="Board agenda: solar and development standards resolution (committee reviewed solar regulation amendments and work-hour limits on 08-10)", outcome="not in platform answer"),
 dict(key="809397", also=["810217", "811229", "811646", "812541", "812949", "812950", "813192"], tech="solar", cls="rules", item="Commission committee and board agendas on the solar farm regulation review: location standards, site design, staff reports (January to July)", outcome="review"),
 dict(key="811630", also=["811321", "811629"], tech="solar", cls="other", item="Board agendas: land leases tied to the Yum Yum Solar site (solar farm water supply land lease; fire department water tank location)", project="Yum Yum Solar", outcome="not in platform answer"),
 dict(key="813463", tech="bess", cls="in_progress", item="Commission committee: Yum Yum BESS rezoning", project="Yum Yum BESS", outcome="not in platform answer"),
 dict(key="818532", tech="substation", cls="other", item="Finance Committee: purchase of real property to build and operate an electric power substation", outcome="not in platform answer"),
 # --- TX ---
 dict(key="593156", tech="substation", cls="approved", item="Planning & Zoning Commission approved specific use permit S-833 for an electrical substation on about 3 acres, 5700 block of Gin Road", project="AEP/Southwestern Electric Power Company", acres="3", outcome="approved", quote="granting a Specific User Permit to allow the one additional use of an electrical substation on an approximate 3-acre tract of land (being Tracts 63A & 63B), J.A. Talbot HRS, A-564, located in the 5700 block of Gin Road."),
 dict(key="593209", also=["593421"], tech="substation", cls="in_progress", item="City Council agendas (07-13 and 08-10): Ordinance 2026-129 granting specific use permit S-833 for an electrical substation, 5700 block of Gin Road", project="AEP/Southwestern Electric Power Company", acres="3", outcome="not in platform answer", quote="Ordinance No. 2026-129 granting a Specific User Permit to allow the one additional use of an electrical substation on an approximate 3-acre tract of land"),
 dict(key="596964", tech="solar", cls="other", item="Commissioners Court agenda: road use agreement with Lavender Solar", project="Lavender Solar", outcome="not in platform answer"),
 dict(key="604141", tech="mixed", cls="opposition_resolution", item="Council agenda: Resolution 2026-02 formally opposing the proposed Marshall Springs Solar Farm and Battery Energy Storage System project in Gillespie County", project="Marshall Springs Solar Farm and BESS", outcome="not in platform answer"),
 dict(key="612260", tech="wind", cls="other", item="Commissioners Court: presentation/update from Engie on decommissioning the Prairie Hill Wind Project turbines", project="Engie (Prairie Hill Wind Project)", outcome="update item"),
 dict(key="613541", tech="solar", cls="other", item="Commissioners Court: authorization of a road use agreement with Pepper Solar Farm, LLC", project="Pepper Solar Farm, LLC", outcome="not in platform answer"),
 dict(key="616450", tech="bess", cls="other", item="City Commission: presentation by East Point Energy on its battery storage project and a community benefit contribution to the city and its development corporation", project="East Point Energy", outcome="presentation"),
 dict(key="790543", tech="pipeline", cls="approved", item="Commissioners Court approved Texas City Hurricane Levee permit TCSW-26-386 for a 24-inch liquid petroleum gas pipeline", outcome="approved"),
 dict(key="790562", tech="pipeline", cls="approved", item="Commissioners Court approved permit HB 26-43 for a 20-inch liquid natural gas pipeline under the Highland Bayou Diversion Channel", outcome="approved"),
 dict(key="790574", tech="pipeline", cls="approved", item="Commissioners Court approved Texas City Hurricane Levee permit TCSW-26-385 for a 12-inch natural gas pipeline near Dike Rd", outcome="approved"),
 dict(key="790935", also=["790936"], tech="pipeline", cls="approved", item="Commissioners Court approved two pipeline easement agreements with MarkWest Energy West Texas Gas Company (TCNC to La Marque; TCNC to GBR)", project="MarkWest Energy West Texas Gas Company, L.L.C.", outcome="approved"),
 # --- UT ---
 dict(key="839301", tech="transmission", cls="in_progress", item="Planning Commission: conditional use permit for Heber Light & Power to upgrade 0.5 miles of transmission line from its Provo River substation (poles 75-100 ft)", project="Heber Light & Power", outcome="not in platform answer"),
 # --- VA ---
 dict(key="610184", tech="bess", cls="approved", item="Council adopted a resolution approving battery energy storage system agreements (RES 26-008)", outcome="adopted"),
 dict(key="845997", tech="solar", cls="in_progress", item="Board of Supervisors: 25SN1167, Summit Ridge Solar Farm (Matoaca)", project="Summit Ridge Solar Farm", outcome="not in platform answer"),
 dict(key="848577", also=["848173", "849634", "850866"], tech="transmission", cls="rules", item="Planning Commission and Board of Supervisors: zoning code amendment on setbacks from electric transmission lines (26PJ0005)", outcome="not in platform answer"),
 dict(key="851165", tech="substation", cls="in_progress", item="Planning Commission: 26SN2139 rezoning with conditional use for Dominion's Sycamore Springs switching station (utility substation) on 30 acres, Bermuda district", project="Dominion", acres="30", outcome="not in platform answer", quote="Dominion Sycamore Springs Switching Station is a request to rezone from Suburban Community (SC) to Suburban Community (SC) with adjustments to ordinance requirements for development standards plus conditional use to permit a utility substation"),
 dict(key="848435", tech="substation", cls="other", item="Board agenda: announcement of a comprehensive plan compliance review for a Rappahannock Electric Cooperative substation, 386 Ashby Station Road", project="Rappahannock Electric Cooperative", outcome="announcement"),
 dict(key="849679", tech="solar", cls="extension", item="Board of Supervisors: special use permit extension SUP-21-0022, 360 Racefield Drive solar farm", outcome="not in platform answer"),
 dict(key="851688", also=["849713", "849869", "850042", "850588", "851107", "851230", "851578", "851662"], tech="bess", cls="rules", item="Planning Commission (tabled 02-24, recommended approval 03-24) and Board of Supervisors: ordinance adding battery energy storage system regulations to the major utility services section of the zoning ordinance", outcome="PC recommended approval; board action not in platform answer"),
 dict(key="852184", tech="solar", cls="other", item="Board of Supervisors: budget amendment appropriating $1,500,000 from the Sycamore Cross Solar Project siting agreement", project="Sycamore Cross Solar Project", outcome="not in platform answer"),
 # --- VT ---
 dict(key="871052", also=["871011"], tech="bess", cls="other", item="Board of Finance and City Council: battery storage approval for the electric department", outcome="not in platform answer"),
 # --- WA ---
 dict(key="735665", tech="solar", cls="other", item="Commissioners: presentation from Conservation Northwest on solar development", project="Conservation Northwest", outcome="presentation", quote="Conservation Northwest - Solar Development"),
 dict(key="741610", tech="bess", cls="other", item="Council agenda: Goldeneye BESS opposition letters", project="Goldeneye BESS", outcome="not in platform answer"),
 dict(key="743219", tech="bess", cls="opposition_resolution", item="Council: Resolution 1187-26 approving a joint letter opposing the siting of the Goldeneye BESS", project="Goldeneye BESS", outcome="not in platform answer", quote="Resolution 1187-26 - Approving Joint Letter in Opposition to Goldeneye BESS siting"),
 dict(key="744519", tech="mixed", cls="moratorium_proposed", item="Council: Ordinance 2114-26, temporary moratorium on energy storage and generation facilities", outcome="not in platform answer"),
 # --- WI ---
 dict(key="621732", tech="solar", cls="other", item="Community Development Committee: resolution recommending approval of a proposed joint development agreement with Xcel Energy on the Ten Mile Creek solar project (committee voted to send members' comments to county counsel)", project="Xcel Energy (Ten Mile Creek solar project)", outcome="comments to counsel (passed)"),
 dict(key="624482", also=["624139"], tech="solar", cls="other", item="County Board approved a resolution regarding negotiations with Xcel Energy on the Ten Mile Creek solar project (committee recommended 06-11)", project="Xcel Energy (Ten Mile Creek solar project)", outcome="approved"),
 dict(key="622736", also=["622356"], tech="solar", cls="approved", item="Common Council approved a land lease and solar easement with OneEnergy Development on city parcel 22-SC-513 (Finance Committee approved as amended)", project="OneEnergy Development, LLC", outcome="approved as amended"),
 dict(key="635850", tech="mixed", cls="other", item="County Board: resolution asking the Wisconsin Counties Association to lobby for greater local control over wind and solar projects", outcome="not in platform answer"),
 dict(key="638707", tech="bess", cls="other", item="Land Services Committee: battery energy storage system discussion and possible action", outcome="not in platform answer"),
 dict(key="638568", tech="mixed", cls="other", item="County Board: request that the Wisconsin Counties Association lobby for greater county control over large-scale wind and solar projects", outcome="not in platform answer"),
]

COLS = ["row_id", "state", "government", "population", "gov_id", "platform", "tech", "cls", "item", "date",
        "body", "project", "mw", "acres", "duration", "outcome", "vote", "evidence", "source_file", "quote",
        "agenda_item_ids", "snapshot_id", "snapshot_sha256", "quote_check"]
PRIVATE = re.compile(r"on behalf of|property owners?|[Ll]andowners?|seconded by|[Mm]otion (was )?made by|Applicant:|Planner:|Representative:|\(Owner\)|\(Applicant")


def all_strings(snapshot_id):
    j = json.load(open(os.path.join(SNAPDIR, f"{snapshot_id}.json"), encoding="utf-8"))
    body = j["body"]
    if not body.lstrip().startswith(("[", "{")):
        return body, j
    out, stack = [], [json.loads(body)]
    while stack:
        n = stack.pop()
        if isinstance(n, dict):
            stack.extend(n.values())
        elif isinstance(n, list):
            stack.extend(n)
        elif isinstance(n, str):
            out.append(n)
    return " | ".join(out), j


def own_title(it, body):
    data = json.loads(body)
    stack = [data]
    while stack:
        n = stack.pop()
        if isinstance(n, dict):
            if str(n.get("EventItemId", "")) == it["vendor_item_id"]:
                return n.get("EventItemTitle") or ""
            if str(n.get("id", "")) == it["vendor_item_id"] and "agendaObjectItemName" in n:
                return n.get("agendaObjectItemName") or ""
            stack.extend(n.values())
        elif isinstance(n, list):
            stack.extend(n)
    raise SystemExit(f"item {it['agenda_item_id']} not in its stored answer")


def evidence_url(it, src):
    host = re.match(r"https://([^/]+)/", src).group(1)
    if it["platform"] == "civicclerk":
        return f"https://{host.split('.')[0]}.portal.civicclerk.com/event/{it['vendor_event_id']}/files"
    if it["platform"] == "escribe":
        return f"https://{host}/Meeting.aspx?Id={it['vendor_event_id']}&Agenda=Agenda&lang=English"
    tenant = re.match(r"https://webapi\.legistar\.com/v1/([^/]+)/", src).group(1)
    return f"https://{tenant}.legistar.com/gateway.aspx?M=L&ID={it['matter_id']}"


def tally(votes):
    t = dict(v.split(":") for v in votes.split(",") if v)
    if not t:
        return ""
    s = f"{t.get('yes', '0')}-{t.get('no', '0')}"
    extra = [f"{t[k]} {k}" for k in ("abstain", "absent", "recused") if k in t]
    return s + (f" ({', '.join(extra)})" if extra else "")


def redact(s):
    for n in NAMES:
        s = re.sub(re.escape(n), "[name removed]", s, flags=re.I)
    return s


new, used, tech_of = [], {}, {}
keyed = sorted(R, key=lambda d: (govs[items[d["key"]]["gov_id"]]["state"], govs[items[d["key"]]["gov_id"]]["government"], items[d["key"]]["date"], d["key"]))
for i, d in enumerate(keyed, FIRST_NEW):
    it = items[d["key"]]
    g = govs[it["gov_id"]]
    hay, snap = all_strings(it["snapshot_id"])
    quote = d.get("quote")
    if not quote:
        quote = strip(own_title(it, snap["body"]))
        if len(quote) > 250:
            quote = quote[:250].rsplit(" ", 1)[0]
    quote = re.sub(r"\s+", " ", strip(quote))
    if canon(quote) not in canon(hay):
        raise SystemExit(f"quote not found in stored answer for {d['key']}: {quote[:80]}")
    if PRIVATE.search(quote):
        raise SystemExit(f"private-person marker in quote for {d['key']}")
    qc = "exact_snapshot"
    if redact(quote) != quote:
        quote, qc = redact(quote), "exact_snapshot_redacted"
    ids = [d["key"]] + d.get("also", [])
    for x in ids:
        if x in used:
            raise SystemExit(f"{x} used twice")
    row = dict(row_id=f"es-{i:04d}", state=g["state"], government=g["government"], population=g["population"],
               gov_id=g["gov_id"], platform=it["platform"], tech=d["tech"], cls=d["cls"], item=redact(d["item"]),
               date=it["date"], body=it["body"], project=redact(d.get("project", "")), mw=d.get("mw", ""),
               acres=d.get("acres", ""), duration=d.get("duration", ""), outcome=d.get("outcome", ""),
               vote=tally(it["votes"]), evidence=evidence_url(it, snap["source_url"]), source_file=snap["source_url"],
               quote=quote, agenda_item_ids=" ".join(ids), snapshot_id=it["snapshot_id"],
               snapshot_sha256=snaps[it["snapshot_id"]]["sha256"], quote_check=qc)
    new.append(row)
    for x in ids:
        used[x] = row["row_id"]
        tech_of[x] = d["tech"]


def keep_first_pass(path, n_rows):
    """The header and the first pass's rows, byte for byte."""
    raw = open(path, "rb").read()
    lines = raw.split(b"\r\n")
    return b"\r\n".join(lines[: n_rows + 1]) + b"\r\n"


def rows_bytes(fields, rows):
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=fields) if isinstance(rows[0], dict) else csv.writer(buf)
    w.writerows(rows)
    return buf.getvalue().encode("utf-8")


ev = os.path.join(HERE, "evidence.csv")
co = os.path.join(HERE, "candidate_outcomes.csv")
ev_bytes = keep_first_pass(ev, FIRST_NEW - 1) + rows_bytes(COLS, new)
open(ev, "wb").write(ev_bytes)
cand = [[k, tech_of[k], "verified", used[k]] for k in sorted(used, key=int)]
co_bytes = keep_first_pass(co, 100) + rows_bytes(None, cand)
open(co, "wb").write(co_bytes)

with open(os.path.join(HERE, "rerun_triage.csv"), "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f)
    w.writerow(["agenda_item_id", "decision", "row_id_or_reason"])
    for h in hits:
        if h in used:
            w.writerow([h, "kept", used[h]])
        elif h in REPEATS:
            w.writerow([h, "repeat_of_first_pass_row", REPEATS[h]])
        else:
            w.writerow([h, "dropped", DROPS.get(h, DROP_DEFAULT)])
missing = [k for k in used if k not in set(hits)]
print("new rows", len(new), "kept items", len(used), "hits", len(hits), "repeats", len(REPEATS),
      "dropped", len(hits) - len(used) - len(REPEATS), "kept-not-in-hits", missing)
