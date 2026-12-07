#!/usr/bin/env python3
"""Legistar staff-report sample. Writes legistar_sample.csv.

Round a (2026-12-03, 24 GETs): one settlement matter from each of the 12 governments with the
most settlement items (Denver left out: its titles already name the department).
Round b (2026-12-03, 306 GETs, option B approved by the chief): two settlement or claim matters
from each of the 86 Legistar governments (Denver left out) with the most such matters in D1, one
more for the 12 round-a governments; matters picked within a government by sha256("tenant:matter").
Both rounds: webapi.legistar.com GETs through check-fetch.mjs (robots obeyed, >= 5 s apart, the
run stopped at the first answer other than 200), /matters/<id>/versions then
/matters/<id>/texts/<latest version>. Every quote is checked word for word against the stored
text and carries no private person's name (rulings/odw-no-private-names).

  WORK=dir python3 -I legistar_sample.py
      WORK/lgt/fetch.json    round a texts (optional: without it the round-a rows already in
                             legistar_sample.csv are kept as they are, quotes trimmed of names)
      WORK/lgt_b/fetch.json, WORK/sel.json    round b texts and selection (legistar_select.py)
      WORK/lgt_c/fetch.json, WORK/sel_c.json  round c texts and selection (legistar_select.py --round c)
"""
import csv
import hashlib
import json
import os
import re

WORK = os.environ.get("WORK", "/tmp/claude-0/w")
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "legistar_sample.csv")

# kind: L liability settlement (a claim or lawsuit against the government settled or paid)
#       C claim received, denied or late-claim application   W workers' compensation
#       X closed-session listing   R report on, or funding for, settlements
#       O other settlement (vendor, contract, tax, land, utility rate, opioid, labour, money in)
#       N not a settlement or claim (the title matched on "Settlement", "Settlers", "claims")
# police_sheriff_jail: police | sheriff | jail | no (the report states a non-police cause) |
#                      unclear (the report does not say which department)
# department_named: yes when the report names the department or agency whose conduct is at issue.

# Round a: tenant -> (agenda_items.id, kind, report states, police/sheriff/jail, department_named, quote)
READ_A = {
    "harriscountytx": (466706, "L", "department not stated", "unclear", "no", "Settlement of a Claim by"),
    "cityofdallas": (471364, "L", "vehicle accident, water utilities employee", "no", "yes",
                     "involving a Dallas Water Utilities Department employee operating a city-owned vehicle"),
    "mountvernonny": (569587, "L", "sidewalk trip and fall", "no", "no", "uneven and cracked portion of the sidewalk"),
    "stpaul": (518880, "L", "paid from the public works tort fund", "no", "yes", "Public Works Tort Liability Fund"),
    "clark": (460819, "L", "bodily injury from an accident; department not stated", "unclear", "no",
              "Liability Settlement Payment"),
    "milwaukee": (154872, "L", "property owner's lawsuit", "no", "no", "Southport Apartments, LLC v. City of Milwaukee"),
    "pinellas": (480684, "O", "opioid distributor case (county is plaintiff)", "no", "no", "AmerisourceBergen"),
    "newbraunfels": (555323, "X", "closed-session listing; nothing stated", "unclear", "no",
                     "pending/contemplated litigation, settlement offer(s)"),
    "oklahomacounty": (488622, "X", "jail authority case, settlement funding in closed session (pilot: excluded)",
                       "jail", "yes", "v. OCCJA"),
    "joliet": (535601, "L", "negligence suit (wrongful death); department not stated", "unclear", "no",
               "lawsuit is a negligence based action"),
    "fortlauderdale": (532047, "L", "auto liability claim; department not stated", "unclear", "no", "Auto Liability Claim"),
    "toledo": (458414, "L", "denied disability accommodation for a group home", "no", "no",
               "denial of a reasonable accommodation request for a group home"),
}

# Round b: agenda_items.id -> (kind, report states, police/sheriff/jail, department_named, quote)
READ_B = {
    465385: ("L", "lawsuit; only the County Attorney (requester) named", "unclear", "no",
             "Request by the County Attorney for approval of an Order Authorizing Settlement"),
    693687: ("O", "construction contract settlement", "no", "no", "sanitary sewer relays"),
    695069: ("C", "property damage claim placed on file; department not stated", "unclear", "no", "Recommendation Place on File"),
    837387: ("L", "damage to a sanitary sewer lateral", "no", "no", "arising from damages to a sanitary sewer lateral"),
    486692: ("X", "jail authority case in closed session", "jail", "yes", "Oklahoma County Criminal Justice Authority"),
    501564: ("C", "title only (a claimant's name)", "unclear", "no", "..Title CLAIM OF"),
    501561: ("C", "title only (a claimant's name)", "unclear", "no", "..Title CLAIM OF"),
    42417: ("L", "property damage at a city storm-debris site", "no", "no",
            "temporary debris storage and reduction site"),
    513407: ("E", "closed-session listing; staff report empty", "unclear", "no", ""),
    516381: ("E", "closed-session listing removed from agenda; staff report empty", "unclear", "no", ""),
    63444: ("R", "monthly settlement report: a Sheriff's Office licensing-policy case settled with no payment",
            "sheriff", "yes", "concealed carry firearm licensing policies in the Sheriff’s Office"),
    475568: ("E", "claim; staff report empty", "unclear", "no", ""),
    569181: ("L", "vehicle damage from a manhole cover", "no", "no", "due to a defective manhole condition"),
    790560: ("L", "settlement naming the Sheriff's Office as defendant (the title says so too)", "sheriff", "yes",
             "Galveston County Sheriff's Office"),
    790956: ("N", "forfeiture judgment revenue", "no", "no", "for judgments on forfeited funds"),
    155724: ("C", "liability claim denied on the risk pool's advice; department not stated", "unclear", "no",
             "Deny the claim per the recommendation of the Municipal Pooling Authority"),
    862812: ("C", "liability claim denied on the risk pool's advice; department not stated", "unclear", "no",
             "Following initial investigation, the Municipal Pooling Authority's recommendation is that the claim be rejected"),
    727108: ("N", "claims docket (bills); staff report empty", "no", "no", ""),
    722890: ("N", "claims docket (bills); staff report empty", "no", "no", ""),
    897390: ("N", "claims docket (bills)", "no", "no", "Authorize Payment of Claims: General Accounts (Pooled Cash)"),
    897535: ("N", "claims docket (bills)", "no", "no", "Authorize Payment of Claims: General Accounts (Pooled Cash)"),
    460551: ("L", "county vehicle rear-ended a car; department not stated", "unclear", "no",
             "the County driver stated his foot slipped off the brake"),
    518729: ("L", "lawsuit against an individual and the city; department not stated", "unclear", "no",
             "for all damages, injuries and costs as alleged in Plaintiff’s Complaint"),
    537557: ("E", "Naper Settlement (a museum) contract; staff report empty", "no", "no", ""),
    538654: ("N", "Naper Settlement (a museum) board minutes", "no", "no", "DEPARTMENT: Naper Settlement"),
    852673: ("L", "pedestrian struck by a police vehicle", "police", "yes", "struck by a City of Yonkers Police Department Vehicle"),
    852671: ("L", "car struck by a sanitation truck", "no", "yes", "struck by a City of Yonkers sanitation truck"),
    156294: ("O", "property assessment appeal", "no", "no", "The Assessor's Office has requested a reduction in value"),
    869242: ("O", "property assessment appeal", "no", "no", "The Assessor's Office has requested a reduction in value"),
    530296: ("X", "workers' compensation claim in closed session", "no", "no", "Workers’ Compensation Claim No."),
    530748: ("N", "budget item (wildfire settlement money)", "no", "no", "Mosquito Fire Settlement funding"),
    903474: ("W", "workers' compensation; Department of Public Safety employee", "unclear", "yes",
             "while employed by the City of Newark, Department of Public Safety"),
    157949: ("L", "constitutional-rights and tort suit; department not stated", "unclear", "no",
             "alleged violations of constitutional rights and for tort injuries sustained in 2020"),
    554718: ("O", "opioid settlement participation", "no", "no", "their role in the opioid crisis"),
    492679: ("C", "claim in closed session; the summary form is the blank template", "unclear", "no",
             "Please choose District and Department from drop down menu"),
    68291: ("C", "claim in closed session; the summary form is the blank template", "unclear", "no",
            "Please choose District and Department from drop down menu"),
    626679: ("O", "property assessment lawsuit", "no", "no", "challenging the 2025 assessment of property"),
    626407: ("W", "workers' compensation settlements in closed session", "unclear", "no",
             "authorize workers’ compensation settlements"),
    480196: ("O", "county's suit against a contractor", "no", "no", "Pinellas County v. Moss & Associates, LLC"),
    655008: ("W", "workers' compensation", "unclear", "no", "Illinois Workers' Compensation Settlement Agreement"),
    655009: ("W", "workers' compensation", "unclear", "no", "Illinois Workers' Compensation Settlement Agreement"),
    552368: ("N", "zoning (planned unit development)", "no", "no", "Planned Unit Development No. 148"),
    552403: ("O", "road contract change order and settlement", "no", "no", "Kenney Fort Boulevard Segments 2&3 Project"),
    44634: ("O", "county building water damage (county property claim)", "no", "yes",
            "causing flooding and water damage to three floors of the building"),
    44514: ("O", "stolen copper wiring (county property claim)", "no", "yes", "replacement of stolen copper wiring"),
    709452: ("L", "lawsuit by a company; department not stated", "unclear", "no",
             "Approve the settlement of a lawsuit brought by Plaintiff Gradetech Inc."),
    709450: ("L", "lawsuit; nothing stated beyond the caption", "unclear", "no",
             "authorize the City Attorney to execute a settlement agreement"),
    512737: ("X", "closed-session agenda (litigation, labour)", "unclear", "no", "CONFERENCE WITH LEGAL COUNSEL-ANTICIPATED LITIGATION"),
    512660: ("N", "mental-health services contract", "no", "no", "Mental Health Services"),
    81938: ("O", "utility fee dispute with a developer", "no", "no", "water and sewer capital cost recovery charge fees"),
    543704: ("L", "motor vehicle accident with a police vehicle; paid from the Police Department budget",
             "police", "yes", "a motor vehicle accident with a police vehicle"),
    156442: ("R", "funding for Kansas City Police Department legal settlements", "police", "yes",
             "Board of Police Commissioners established settlement agree"),
    882911: ("R", "transfer of $5.9M to the police legal expense fund", "police", "yes", "KCPDU Police Legal Expense Fund"),
    85388: ("C", "late-claim application denied; department not stated", "unclear", "no",
            "related to an incident alleged to have occurred on February 2, 2026"),
    558846: ("C", "late-claim application; department not stated", "unclear", "no", "to Present Late Claim Against the County"),
    71504: ("N", "road land purchase (Settlers Hill)", "no", "no", "Fabyan Parkway Intersection Improvements"),
    504991: ("N", "engineering contract (Settlers Hill)", "no", "no", "FABYAN PARKWAY INTERSECTION IMPROVEMENTS"),
    78751: ("W", "workers' compensation", "unclear", "no", "Motion Authorizing Settlement of Workers’ Compensation Claims"),
    73149: ("X", "workers' compensation case in closed session", "unclear", "no", "PSI Administered by Tristar Risk Management"),
    73259: ("X", "workers' compensation case in closed session", "unclear", "no", "PSI Administered by Tristar Risk Management"),
    860176: ("L", "employment-rights (USERRA) suit; department not stated", "unclear", "no",
             "Uniformed Services Employment and Reemployment Rights Act of 1994"),
    860353: ("L", "injury at a county park", "no", "no", "negligence and premises liability from an incident"),
    481709: ("W", "workers' compensation lien", "unclear", "no", "settle workers' compensation lien"),
    481864: ("W", "workers' compensation lien", "unclear", "no", "settle workers’ compensation lien"),
    867214: ("L", "lawsuit against an individual; department not stated", "unclear", "no",
             "settlement agreement that has been negotiated in the pending litigation"),
    864661: ("L", "notice of claim about a traffic stop; department not named", "unclear", "no",
             "related to a traffic stop"),
    785847: ("O", "state environmental enforcement (county utilities)", "no", "yes",
             "Southwest Regional Water Reclamation Facility"),
    787662: ("O", "land-use settlement amendment", "no", "no", "Agricultural Enclave Application"),
    155209: ("N", "recreation centre rates (Old Settlers)", "no", "no", "DEPARTMENT: Parks & Recreation"),
    857811: ("O", "gas utility rate settlement", "no", "no", "Atmos Energy Corp., Mid-Tex Division"),
    861453: ("X", "closed-session listing", "unclear", "no", "Consultation with City Attorney"),
    861774: ("X", "closed-session listing", "unclear", "no", "Consultation with City Attorney"),
    508636: ("N", "labour-judgment enforcement programme", "no", "no", "Enforce Final Judgments for Labor Law Violations"),
    509038: ("X", "closed-session listing", "unclear", "no", "Conference with Legal Counsel - Existing Litigation"),
    456715: ("L", "bus-bench agreement dispute", "no", "no", "purchased bus benches in accordance with an agreement"),
    526376: ("W", "Industrial Commission (workers' compensation) settlement", "unclear", "no",
             "To Authorize N.C. Industrial Commission Settlement"),
    526266: ("L", "federal suit; only the caption and amount", "unclear", "no",
             "Authorize the County Manager to execute a settlement agreement"),
    635817: ("E", "personal-injury settlement; staff report empty", "unclear", "no", ""),
    96364: ("E", "personal-injury settlement; staff report empty", "unclear", "no", ""),
    78382: ("W", "workers' compensation, Fire Rescue employee", "no", "yes", "Hernando County Fire Rescue"),
    78419: ("W", "workers' compensation, Fire Rescue employee", "no", "yes", "Hernando County Fire Rescue"),
    576205: ("N", "police training simulator purchase", "police", "yes", "Laser Shot Judgment Training System"),
    575449: ("N", "replacement police vehicles from the liability claims fund", "police", "yes",
             "four replacement vehicles for the Ocala Police Department"),
    892260: ("O", "fire station construction dispute", "no", "no", "Fire Station #39 project"),
    892437: ("O", "insurer settlement over a fair-housing case", "no", "no", "violated the Fair Housing Act"),
    142053: ("R", "quarterly workers' compensation settlement report", "unclear", "no",
             "Quarterly Settlement Report: Workers’ Compensation Claims Against the City"),
    142055: ("R", "quarterly liability claims report; claims listed only in an attachment", "unclear", "no",
             "Quarterly Report: Liability Claims Against the City"),
    558918: ("O", "city is the plaintiff", "no", "no", "PAYMENT TO THE CITY OF DULUTH IN THE AMOUNT OF $20,000"),
    559529: ("L", "house damaged by a city tree-felling crew", "no", "no",
             "damaged by a City of Duluth tree falling on the house during city tree-felling operations"),
    528747: ("X", "closed-session listing", "unclear", "no", "Closed Session Tuesday, August 11, 2026"),
    528300: ("O", "planning settlement with a developer", "no", "no", "FROM: Planning Department"),
    535571: ("L", "negligence suit; department not stated", "unclear", "no", "is a negligence based action filed against the City"),
    577370: ("L", "property damage from a blocked city sewer line", "no", "no", "blockage in the City's sewer line"),
    578202: ("O", "land purchase for a wastewater project", "no", "no", "18-Inch Gilleland Wastewater Interceptor Project"),
    571272: ("E", "property assessment lawsuit; staff report empty", "no", "no", ""),
    88683: ("E", "water-plant contract settlement; staff report empty", "no", "no", ""),
    782406: ("O", "consent order; nothing stated", "unclear", "no", "Stipulation, Agreed Settlement, and Consent Order"),
    782230: ("L", "settlement of a cause number; nothing stated", "unclear", "no", "Discuss Settlement in Cause No."),
    901865: ("R", "bonds to pay final judgments", "unclear", "no", "FOR THE PURPOSE OF PAYING FINAL JUDGMENTS"),
    901864: ("R", "bonds to pay final judgments", "unclear", "no", "FOR THE PURPOSE OF PAYING FINAL JUDGMENTS"),
    556083: ("L", "collision with a city vehicle; department not stated", "unclear", "no",
             "a City Employee driving a City Vehicle collided with their vehicle"),
    555532: ("O", "developer dispute (Bert Harris claim)", "no", "no", "including the Bert Harris Claim"),
    644095: ("O", "opioid settlement participation", "no", "no", "a new national opioid settlement subject to OneOhio"),
    643887: ("O", "health-insurance consortium withdrawal", "no", "no", "Central Ohio Health Care Consortium"),
    535667: ("W", "workers' compensation", "unclear", "no", "For A Workers' Compensation Claim"),
    536124: ("L", "trip and fall on a city sidewalk", "no", "no", "trip and fall accident involving a City-owned sidewalk"),
    778954: ("O", "insurance money received by the county", "no", "no", "funded by insurance settlement funds received by the County"),
    132924: ("R", "appropriation authority for risk-management funds", "unclear", "no",
             "to facilitate the timely management and settlement of claims"),
    539263: ("N", "claims administration contract", "no", "no", "third party liability claims administration services"),
    538817: ("N", "capital budget from settlement funds", "no", "no", "Park Restroom Construction and Replacement"),
    557671: ("X", "closed-session listing", "unclear", "no", "CONFERENCE WITH LEGAL COUNSEL - ANTICIPATED LITIGATION"),
    85327: ("X", "closed-session listing", "unclear", "no", "CONFERENCE WITH LEGAL COUNSEL – EXISTING LITIGATION"),
    35963: ("O", "school-facilities class settlement report", "no", "no", "class action against the State of California"),
    29602: ("O", "fire district enforcement settlements report", "no", "no", "San Bernardino County Fire Protection District"),
    540376: ("O", "contractor and insurer settlement (pump station)", "no", "no", "Water and Sewer Utilities Department"),
    541332: ("X", "closed session; the city is a claimant against a state agency", "no", "no",
             "California Department of Water Resources"),
    537173: ("N", "ordinance on the City Manager's settlement authority", "no", "no", "City Manager Claims Settlement Authority"),
    537193: ("N", "ordinance on the City Manager's settlement authority", "no", "no", "City Manager Claims Settlement Authority"),
    525529: ("O", "insurer pays the Sheriff's Office for a wrecked patrol vehicle (money in)", "sheriff", "yes",
             "a Baldwin County Sheriff’s Office Deputy was involved in a motor vehicle accident"),
    525080: ("O", "write-off of an uncollectable judgment", "no", "no", "Finance Department will process write-off"),
    556431: ("O", "developer accessibility settlement", "no", "no", "Required Accessibility and Public Works Improvements"),
    85147: ("N", "claims administration contract", "no", "no", "General Liability Claims Administration"),
    561947: ("O", "developer bridge agreement", "no", "no", "Termination of Transportati"),
    86245: ("E", "disputed claims in a whistleblower disclosure; staff report empty", "unclear", "no", ""),
    651679: ("N", "planning approval", "no", "no", "Hercules New Town Center Environmental Impact Report"),
    651808: ("N", "planning approval", "no", "no", "Hercules New Town Center Environmental Impact Report"),
    748924: ("L", "wrongful-death suit with a private co-defendant; department not stated", "unclear", "no",
             "seeking damages for the alleged wrongful death of"),
    749076: ("O", "property assessment class action", "no", "no", "settlement of the assessment class action case"),
    523989: ("N", "historic district (First Settlement)", "no", "no", "First Settlement Historic District"),
    521942: ("N", "historic district (First Settlement)", "no", "no", "First Settlement Historic District"),
    83490: ("O", "insurer pays the borough on a project", "no", "no", "From RLI Insurance Company"),
    551677: ("N", "road budget (Settlers Bay)", "no", "no", "Settlers Bay Drive Pavement Preservation"),
    822417: ("O", "labour settlement with the deputy sheriffs' union (overtime)", "sheriff", "yes",
             "Milwaukee Deputy Sheriffs’ Association"),
    808962: ("R", "informational report on settlement payments; staff report has no body", "unclear", "no",
             "providing an informational report regarding claim and litigation settlement payments"),
    85852: ("O", "housing development dispute", "no", "no", "Housing Development Project"),
    85853: ("O", "development dispute", "no", "no", "Mixed-Use Development Project"),
    586536: ("W", "workers' compensation", "unclear", "no", "Workers’ Compensation Case Number 25 WC 03873"),
    586044: ("W", "workers' compensation annuity", "unclear", "no", "Medicare Set-Aside Annuity"),
    511668: ("N", "transit fund claim", "no", "no", "Annual Claim of Funds"),
    73935: ("O", "Williams Act settlement report", "no", "no", "Williams Act Settlement Annual Report"),
    562986: ("N", "opioid-settlement-funded services contract", "no", "no", "OASAS Authorized Settlement Funded Services"),
    562987: ("N", "opioid-settlement-funded services contract", "no", "no", "OASAS Authorized Settlement Funded Services"),
    652996: ("O", "zoning mediation", "no", "no", "Mediated Settlement Agreement"),
    652896: ("W", "workers' compensation", "unclear", "no", "Workers' Compensation Claim Settlement Agreement"),
    659840: ("N", "hangar purchase closing statement", "no", "no", "for the purchase of the airport hangar"),
    660760: ("L", "settlement and release; title only", "unclear", "no",
             "Authorize Mayor to execute Settlement Agreement and Final Release of All Claims"),
    565337: ("N", "museum agreement", "no", "no", "Alameda Museum Agreement"),
    495818: ("N", "hearing on assessment judgments", "no", "no", "unfavorable court judgment on commercial property assessments"),
    579704: ("O", "short-term rental ordinance suit", "no", "no", "Short-Term Rental Ordinance"),
    684626: ("X", "claim in closed session", "unclear", "no", "ANTICIPATED LITIGATION"),
    630749: ("O", "gas utility rate settlement", "no", "no", "Atmos Energy Corp., Mid-Tex Division"),
    551227: ("O", "gas utility rate settlement", "no", "no", "Atmos Energy Corp., Mid-Tex Division"),
    480095: ("L", "civil-rights suit against the Sheriff's Office and its employees", "sheriff", "yes",
             "present and former employees of the Bergen County Sheriff’s Office"),
}


# Round c (2026-12-03, option C approved by the chief): every unread settlement or claim matter in
# legistar_pool.sql's result for the 7 governments whose round-b reports name the department
# (Yonkers, Ann Arbor, Galveston County, Kansas City, Contra Costa County, Dallas, St. Paul): 132
# matters, 264 GETs plus one retried after a dropped connection.
# agenda_items.id -> (kind, report states, police/sheriff/jail, department_named, quote)
READ_C = {
    789751: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    789741: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    790163: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    790165: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    790554: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    790854: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    790855: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    790985: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    791232: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    136644: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    137067: ('L', 'release and settlement; staff report repeats the title, no department', 'unclear', 'no', 'arising from an incident that occurred on or about'),
    472095: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    472096: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    472588: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    472589: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    473252: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    473673: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    474466: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    475256: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    475257: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    475258: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    499575: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    499576: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    477959: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    45454: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    52999: ('N', 'risk-management software contract', 'no', 'no', 'Contract with Riskonnect, Inc'),
    53002: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    59176: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    59177: ('W', "workers' compensation settlement report", 'unclear', 'no', "Workers' Compensation"),
    468622: ('L', 'motor vehicle accident, Dallas Police Department officer', 'police', 'yes', 'involving a Dallas Police Department officer'),
    468623: ('L', 'motor vehicle accident, Dallas Police Department officer', 'police', 'yes', 'involving a Dallas Police Department officer'),
    468790: ('L', 'motor vehicle accident, Dallas Police Department officer', 'police', 'yes', 'involving a Dallas Police Department officer'),
    468967: ('L', 'motor vehicle accident, Dallas Police Department officer', 'police', 'yes', 'involving a Dallas Police Department officer'),
    469156: ('L', 'motor vehicle accident, Dallas Department of Transportation and Public Works employee', 'no', 'yes', 'involving a Dallas Department of Transportation and Public Works employee'),
    469408: ('L', 'motor vehicle accident, Department of Sanitation Services employee', 'no', 'yes', 'involving a Department of Sanitation Services employee'),
    469409: ('L', 'motor vehicle accident, Dallas Police Department officer', 'police', 'yes', 'involving a Dallas Police Department officer'),
    469560: ('L', 'motor vehicle accident, Dallas Water Utilities employee', 'no', 'yes', 'involving a Dallas Water Utilities employee'),
    469561: ('L', 'motor vehicle accident, Dallas Police Department officer', 'police', 'yes', 'involving a Dallas Police Department officer'),
    469779: ('L', 'motor vehicle accident, Department of Sanitation Services employee', 'no', 'yes', 'involving a Department of Sanitation Services employee'),
    469966: ('L', 'motor vehicle accident, Dallas Police Department employee', 'police', 'yes', 'involving a Dallas Police Department employee'),
    470158: ('L', 'motor vehicle accident, Department of Code Compliance employee', 'no', 'yes', 'involving a Department of Code Compliance employee'),
    470259: ('L', 'motor vehicle accident, Department of Sanitation Services employee', 'no', 'yes', 'involving a Department of Sanitation Services employee'),
    470525: ('L', 'motor vehicle accident, Dallas Fire-Rescue employee', 'no', 'yes', 'involving a Dallas Fire-Rescue employee'),
    470543: ('L', 'motor vehicle accident, Dallas Fire-Rescue employee', 'no', 'yes', 'involving a Dallas Fire-Rescue employee'),
    470834: ('L', 'motor vehicle accident, Department of Code Compliance employee', 'no', 'yes', 'involving a Department of Code Compliance employee'),
    470992: ('L', 'motor vehicle accident, Department of Code Compliance employee', 'no', 'yes', 'involving a Department of Code Compliance employee'),
    40206: ('L', 'motor vehicle accident, Dallas Park & Recreation Department employee', 'no', 'yes', 'involving a Dallas Park & Recreation Department employee'),
    41468: ('L', 'motor vehicle accident, Dallas Police Department officer', 'police', 'yes', 'involving a Dallas Police Department officer'),
    41469: ('L', 'motor vehicle accident, Dallas Water Utilities Department employee', 'no', 'yes', 'involving a Dallas Water Utilities Department employee'),
    41470: ('L', 'motor vehicle accident, Dallas Police Department employee', 'police', 'yes', 'involving a Dallas Police Department employee'),
    42418: ('L', 'motor vehicle accident, Dallas Police Department employee', 'police', 'yes', 'involving a Dallas Police Department employee'),
    42419: ('L', 'motor vehicle accident, Dallas Police Department employee', 'police', 'yes', 'involving a Dallas Police Department employee'),
    516941: ('L', "claim paid from the City of Saint Paul's Regional Water Services Tort Liability Fund", 'no', 'yes', "City of Saint Paul's Regional Water Services Tort Liability Fund"),
    517386: ('L', "claim paid from the City of Saint Paul's Fire Department Tort Liability Fund", 'no', 'yes', "City of Saint Paul's Fire Department Tort Liability Fund"),
    517387: ('L', "claim paid from the City of Saint Paul's Public Works Department Tort Liability Fund", 'no', 'yes', "City of Saint Paul's Public Works Department Tort Liability Fund"),
    517644: ('L', 'claim paid from the City of Saint Paul’s DSI Department Tort Liability Fund', 'no', 'yes', 'City of Saint Paul’s DSI Department Tort Liability Fund'),
    518045: ('L', 'claim paid from the City of Saint Paul Parks and Recreation Tort Liability Fund', 'no', 'yes', 'City of Saint Paul Parks and Recreation Tort Liability Fund'),
    518525: ('L', "claim paid from the City of Saint Paul's Fire Department Tort Liability Fund", 'no', 'yes', "City of Saint Paul's Fire Department Tort Liability Fund"),
    518662: ('L', "claim paid from the City of Saint Paul's Police Department Tort Liability Fund", 'police', 'yes', "City of Saint Paul's Police Department Tort Liability Fund"),
    75463: ('L', 'claim paid from the St. Paul Regional Water Department Tort Liability Fund', 'no', 'yes', 'St. Paul Regional Water Department Tort Liability Fund'),
    75465: ('L', 'claim paid from the St. Paul Regional Water Tort Liability Fund', 'no', 'yes', 'St. Paul Regional Water Tort Liability Fund'),
    75473: ('L', "claim paid from the City of Saint Paul's Police Liability Fund", 'police', 'yes', "City of Saint Paul's Police Liability Fund"),
    852429: ('L', 'employment claim against the school district', 'no', 'yes', 'alleged employment law violations arising out of Complainant’s employment with the Yonkers Public Schools'),
    852430: ('L', 'fall at a public school', 'no', 'yes', 'at the Vive School in Yonkers'),
    852431: ('L', 'conduct by a school teacher', 'no', 'yes', 'conduct by a school teacher'),
    852470: ('L', 'injury boarding an Office of the Aging van', 'no', 'yes', 'a van operated by the Office of the Aging'),
    852478: ('O', 'construction contract settlement', 'no', 'no', 'APPROVING A SETTLEMENT WITH GTL CONSTRUC'),
    852583: ('L', 'motor vehicle accident involving a police unit', 'police', 'yes', 'involving a Yonkers Police Department unit'),
    852584: ('L', 'rear-ended by a public works vehicle', 'no', 'yes', 'when a DPW vehicle rear-ended'),
    852586: ('N', 'budget transfer', 'no', 'no', 'A SPECIAL ORDINANCE AMENDING THE BUDGET FOR THE CITY OF YONKERS'),
    852672: ('L', 'slip and fall at an intersection', 'no', 'no', 'slip and fall accident at the intersection'),
    852807: ('L', 'motor vehicle accident with a city truck', 'no', 'no', 'a motor vehicle accident involving a city truck'),
    852898: ('O', 'state petroleum-spill cost recovery', 'no', 'no', 'arising out of a petroleum spill'),
    852899: ('L', 'trip on an exposed bolt in a school auditorium', 'no', 'yes', 'removed years earlier by school staff'),
    852900: ('L', 'trip and fall in a sidewalk tree well', 'no', 'no', 'sidewalk/tree well area'),
    155095: ('L', 'civil-rights suit; the title says excessive force while detaining; the department is not named', 'unclear', 'no', 'for violation of civil rights arising out of an alleged incident'),
    155105: ('L', 'motor vehicle accident with a public works truck', 'no', 'yes', 'a Department of Public Works Mack Truck'),
    155120: ('N', 'crime-lab grant for the Police Department', 'police', 'yes', 'increasing revenues and appropriations for the Police Department'),
    542191: ('L', 'trip and fall on a city sidewalk', 'no', 'no', 'trip and fall on a City sidewalk'),
    542221: ('O', 'city is the plaintiff', 'no', 'no', 'the City filed a lawsuit against Tetra Tech'),
    542914: ('L', 'attorney fees in a tire-chalking (parking) class action, paid from the Police Department budget', 'police', 'yes', 'payment for the attorney fee settlement shall come from the Police Department General Fund Budget'),
    543713: ('L', 'suit against a police officer over a traffic stop', 'police', 'yes', "filed a lawsuit against one of the City's police officers alleging a constitutional violation during a traffic stop"),
    81900: ('L', 'motor vehicle accident with a police vehicle', 'police', 'yes', 'a motor vehicle accident with a police vehicle'),
    81936: ('O', 'payment-in-lieu-of-tax fee dispute', 'no', 'no', 'Payment in Lieu of Tax ordinance'),
    789729: ('N', 'juvenile justice budget transfer', 'no', 'no', 'Alternative Education Program settle funds'),
    790164: ('O', 'opioid settlement participation', 'no', 'no', "Six (6) Remnant Defendants' Settlement Agreement"),
    790166: ('O', 'opioid settlement', 'no', 'no', "Six (6) Remnant Defendants' Settlement Agreement"),
    790138: ('N', 'tobacco settlement spending statement', 'no', 'no', 'Tobacco Settlement Distribution Expenditure Statement'),
    790171: ('O', 'contractor settlement', 'no', 'no', 'settlement agreement with Sovereign Builders Inc.'),
    790249: ('L', 'personal property claim; staff report repeats the title', 'unclear', 'no', 'for the settlement of a personal property claim loss'),
    790255: ('R', 'budget transfer to fund a settlement', 'unclear', 'no', 'Settlement Claims to fund settlement payment'),
    790353: ('R', 'budget transfer correcting a settlement payment', 'unclear', 'no', 'Self Insurance - Settlement Claim to correct prior transfers'),
    790576: ('N', 'insurance premium budget transfer', 'no', 'no', 'Liability Premium'),
    790986: ('L', 'personal property claim; staff report repeats the title', 'unclear', 'no', 'for the settlement of a personal property claim'),
    791184: ('L', 'personal property claim; staff report repeats the title', 'unclear', 'no', 'for the settlement of a personal property claim'),
    791691: ('O', 'county suits over cruise terminals', 'no', 'no', 'Galveston County v. Galveston Cruise Terminals, LLC'),
    137057: ('O', 'opioid settlement participation', 'no', 'no', 'Albertsons Settlement'),
    884454: ('L', 'lawsuit paid from the public official liability fund; department not stated', 'unclear', 'no', 'Public Official Liability Fund'),
    884428: ('L', 'lawsuit paid from the automobile liability fund; department not stated', 'unclear', 'no', 'Automobile Liability Fund'),
    885267: ('L', 'lawsuit paid from the public official liability fund; department not stated', 'unclear', 'no', 'Public Official Liability Fund'),
    890285: ('W', "workers' compensation", 'unclear', 'no', "Workers' Compensation benefit"),
    891423: ('L', 'lawsuit paid from the public official liability fund; department not stated', 'unclear', 'no', 'Public Official Liability Fund'),
    890588: ('O', "city's own claims against carmakers", 'no', 'no', 'affirmative claims against Hyundai Motor America, Inc. and Kia America, Inc.'),
    472226: ('R', 'settlement report: civil-rights cases ($200,000; $3,550,000), department not named', 'unclear', 'no', 'approved a settlement in this civil rights/wrongful death case'),
    472507: ('O', 'development settlement-agreement compliance review', 'no', 'no', 'Settlement Agreement Annual Compliance Review'),
    473595: ('R', 'settlement report: an excessive-force case ($600,000), department not named', 'unclear', 'no', 'approved a settlement in this excessive force case'),
    474084: ('N', 'building repair procurement', 'no', 'no', 'Hope House Foundation Repairs Project'),
    474782: ('R', 'settlement report: roadway and employment cases', 'no', 'no', 'dangerous condition of roadway case'),
    475571: ('R', 'settlement report: an employment case', 'no', 'no', 'settlement in this employment case'),
    499429: ('R', 'settlement report: medical negligence cases, department not named', 'unclear', 'no', 'settlement in this medical negligence case'),
    477508: ('N', 'building repair contract', 'no', 'no', 'Hope House Foundation Repairs Project'),
    478464: ('R', 'settlement report: a federal civil-rights case ($75,000), department not named', 'unclear', 'no', 'settlement in this federal civil rights lawsuit'),
    52922: ('R', 'settlement report: a motor vehicle case, department not named', 'unclear', 'no', 'settlement in this motor vehicle accident case'),
    63536: ('C', 'claims denied (vehicle, scooter, transit incidents); departments not named', 'unclear', 'no', 'Personal injury claim related to vehicle accident'),
    469157: ('L', 'bankruptcy preference suit against the water utility', 'no', 'yes', 'filed a lawsuit against Dallas Water Utilities'),
    469158: ('L', "accident with a sanitation employee's vehicle", 'no', 'yes', 'a Department of Sanitation Services employee'),
    469762: ('L', 'motor vehicle accident, Department of Transportation and Public Works employee', 'no', 'yes', 'involving a Department of Transportation and Public Works employee'),
    470835: ('L', 'motor vehicle accident, Department of Transportation and Public Works employee', 'no', 'yes', 'involving a Department of Transportation and Public Works employee'),
    470159: ('O', 'ethics sanction settlement', 'no', 'no', 'Office of the Inspector General'),
    470258: ('L', 'discrimination charge by a water utilities employee', 'no', 'yes', 'Dallas Water Utilities Department filed a Charge of Discrimination'),
    470277: ('O', 'suit by other governments over a business relocation', 'no', 'no', 'relocation of a Home Depot distribution center'),
    470497: ('L', 'handling of donations to police headquarters and a whistleblower claim; not a conduct claim', 'police', 'yes', 'monetary donations delivered to Dallas Police Department headquarters'),
    470993: ('N', 'outside counsel contract', 'no', 'no', 'professional services contract with Covington & Burling LLP'),
    471173: ('L', 'contractor claim on a water utilities contract', 'no', 'yes', 'awarded Dallas Water Utilities Contract No. 21-319'),
    471174: ('L', 'fall into an uncovered manhole', 'no', 'no', 'after falling into an uncovered manhole'),
    517502: ('L', '$9.5M suit against individuals and the city; department not stated', 'unclear', 'no', 'pay the amount of $9,500,000.00'),
    518517: ('L', 'federal suit; department not stated', 'unclear', 'no', 'pay the amount of $350,000 in full and final settlement'),
    518614: ('R', 'judgment bonds', 'unclear', 'no', 'issuance of Judgment Bonds, Series 2026A'),
    518598: ('L', 'suit against the city and a council member', 'no', 'yes', 'in her individual capacity'),
    519030: ('L', 'employment claim by a Fire Department employee', 'no', 'yes', 'former Saint Paul Fire Department employee'),
    75277: ('E', 'lawsuit by a street-preservation group; staff report empty', 'no', 'no', ''),
    75461: ('L', 'suit against an individual in his official capacity and the city; department not stated', 'unclear', 'no', 'in his individual and official capacity'),
}


def norm(raw):
    return re.sub(r"\s+", " ", json.loads(raw).get("MatterTextPlain") or "")


def read_round(sub):
    path = os.path.join(WORK, sub, "fetch.json")
    if not os.path.exists(path):
        return None
    out = []
    for x in json.load(open(path)):
        if x["outcome"] != "fetched":
            raise SystemExit(f"{x['url']}: {x['outcome']}")
        raw = open(os.path.join(WORK, sub, os.path.basename(x["file"])), "rb").read()
        out.append((x, raw, norm(raw)))
    return out


def row(rnd, tenant, aid, kind, states, psj, named, quote, url, raw, text, at):
    check = "empty" if not text else ("exact" if quote and quote.lower() in text.lower() else "MISSING")
    if not quote and text:
        check = "MISSING"
    return {"round": rnd, "tenant": tenant, "agenda_item_id": aid, "kind": kind, "source_file": url,
            "sha256": hashlib.sha256(raw).hexdigest(), "fetched_at": at, "staff_report_states": states,
            "department_named": named, "police_sheriff_jail": psj, "quote": quote, "quote_check": check}


rows = []
a = read_round("lgt")
if a is not None:
    for x, raw, text in a:
        tenant = x["url"].split("/v1/")[1].split("/")[0]
        aid, kind, states, psj, named, quote = READ_A[tenant]
        rows.append(row("a", tenant, aid, kind, states, psj, named, quote, x["url"], raw, text, x.get("fetchedAt", "")))
else:  # keep round a as committed; each new quote is a substring of the quote already checked
    for r in csv.DictReader(open(OUT)):
        if r.get("round", "a") != "a":
            continue
        aid, kind, states, psj, named, quote = READ_A[r["tenant"]]
        assert quote in r["quote"], r["tenant"]
        rows.append({"round": "a", "tenant": r["tenant"], "agenda_item_id": aid, "kind": kind,
                     "source_file": r["source_file"], "sha256": r["sha256"], "fetched_at": r["fetched_at"],
                     "staff_report_states": states, "department_named": named, "police_sheriff_jail": psj,
                     "quote": quote, "quote_check": r["quote_check"]})

for rnd, sub, selfile, table in (("b", "lgt_b", "sel.json", READ_B), ("c", "lgt_c", "sel_c.json", READ_C)):
    sel = {(s["tenant"], str(s["matter_id"])): s["id"] for s in json.load(open(os.path.join(WORK, selfile)))}
    for x, raw, text in read_round(sub):
        tenant = x["url"].split("/v1/")[1].split("/")[0]
        aid = sel[(tenant, x["url"].split("/matters/")[1].split("/")[0])]
        kind, states, psj, named, quote = table[aid]
        rows.append(row(rnd, tenant, aid, kind, states, psj, named, quote, x["url"], raw, text, x.get("fetchedAt", "")))

with open(OUT, "w", newline="") as f:
    w = csv.DictWriter(f, list(rows[0]))
    w.writeheader()
    w.writerows(rows)

print(len(rows), "matters; quote checks", sorted({r["quote_check"] for r in rows}))
for rnd, k in [(rnd, k) for rnd in "abc" for k in "LCWXRONE"]:
    sub = [r for r in rows if r["kind"] == k and r["round"] == rnd]
    if not sub:
        continue
    print(rnd, end=" ")
    print(k, len(sub), {v: sum(1 for r in sub if r["police_sheriff_jail"] == v)
                        for v in ("police", "sheriff", "jail", "no", "unclear")},
          "department named", sum(1 for r in sub if r["department_named"] == "yes"))
