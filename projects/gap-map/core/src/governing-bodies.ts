// Reviewed governing bodies (docs/research/officials-roster/README.md, "Bodies" rule 1 and
// "Round 2"): Legistar bodies that ARE a government's council or board although the client did
// not type them "Primary Legislative Body". The type rule (official-terms.ts isGoverningBodyType)
// reads the client's own label; these clients renamed Legistar's default legislative body type
// (BodyTypeId 42 in most) to "City Council", "County Board" and the like, so their council read
// `appointed` and no member could verify.
//
// The list is code-owned and reviewed by a person (an agent session counts only with the review
// recorded here). Each entry names the stored raw /bodies answer it was judged from (snapshot id
// and the first 16 hex of its sha256, both in source_snapshots), the body as that answer states
// it, and the label the client gave it. shapeLegistarTerms applies an entry only when the client's
// latest stored /bodies answer still holds that BodyId under exactly that name and the client
// serves exactly that one government; anything else is reported, never applied.
//
// Never add a committee, a commission, a youth council, a joint or work session, or any body
// whose members are not the government's elected governing body: a governing seat is what lets
// an official verify (official-verify.ts). Tests enforce the committee guard.
import type { LegistarBody } from "./official-terms.js";

export interface ReviewedGoverningBody {
  /** Legistar client (meeting_sources.tenant). */
  client: string;
  /** governments.id the client serves (one government only). */
  governmentId: string;
  /** BodyId in the client's /bodies answer. */
  bodyId: number;
  /** BodyName exactly as the stored answer states it. */
  bodyName: string;
  /** BodyTypeName as the client typed it: why the type rule missed it. */
  statedType: string;
  /** source_snapshots.id of the stored /bodies answer this was judged from. */
  snapshotId: number;
  /** First 16 hex of that snapshot's sha256. */
  sha256: string;
  /** When and in which task it was reviewed. */
  reviewed: string;
}

const R2 = "2026-12-03 odw-officials-verify-2 (PR #318), odw-officials-governing-bodies-list";

/**
 * The reviewed list. Picked in round 2 by body name and a current member count matching the seat
 * count (README "Round 2", round2.sql); each re-read from its stored /bodies answer (sha256 match).
 */
export const REVIEWED_GOVERNING_BODIES: readonly ReviewedGoverningBody[] = [
  {
    client: "sanbernardino",
    governmentId: "161110",
    bodyId: 138,
    bodyName: "Board of Supervisors Regular Meeting",
    statedType: "Board of Supervisors",
    snapshotId: 135849,
    sha256: "4770077c4854dc6c",
    reviewed: R2,
  },
  {
    client: "sanbernardino",
    governmentId: "161110",
    bodyId: 218,
    bodyName: "Board of Supervisors Special Meeting",
    statedType: "Special Meeting",
    snapshotId: 135849,
    sha256: "4770077c4854dc6c",
    reviewed: R2,
  },
  {
    client: "sanbernardino",
    governmentId: "161110",
    bodyId: 300,
    bodyName: "Board of Supervisors Emergency Meeting",
    statedType: "Emergency Meeting",
    snapshotId: 135849,
    sha256: "4770077c4854dc6c",
    reviewed: R2,
  },
  {
    client: "pinellas",
    governmentId: "161563",
    bodyId: 213,
    bodyName: "Board of County Commissioners",
    statedType: "Board of County Commissioners",
    snapshotId: 135307,
    sha256: "e4496cad85b1c9c2",
    reviewed: R2,
  },
  {
    client: "jacksonco",
    governmentId: "168741",
    bodyId: 23,
    bodyName: "County Legislature",
    statedType: "County Legislature",
    snapshotId: 132941,
    sha256: "7d2d58112d7d4b7d",
    reviewed: R2,
  },
  {
    client: "denver",
    governmentId: "194647",
    bodyId: 138,
    bodyName: "City Council",
    statedType: "City Council",
    snapshotId: 130378,
    sha256: "c8e03968db7b795e",
    reviewed: R2,
  },
  {
    client: "arapahoe",
    governmentId: "161307",
    bodyId: 138,
    bodyName: "Board of County Commissioners Business Meeting",
    statedType: "Business Meeting",
    snapshotId: 128971,
    sha256: "94dac19e36a0c4f4",
    reviewed: R2,
  },
  {
    client: "dane",
    governmentId: "177056",
    bodyId: 138,
    bodyName: "County Board",
    statedType: "County Board",
    snapshotId: 130249,
    sha256: "3df51ac35ee6a0e0",
    reviewed: R2,
  },
  {
    client: "santabarbara",
    governmentId: "161114",
    bodyId: 1,
    bodyName: "BOARD OF SUPERVISORS",
    statedType: "Board of Supervisors",
    snapshotId: 135954,
    sha256: "eda7e4858443f8eb",
    reviewed: R2,
  },
  {
    client: "richmondva",
    governmentId: "194178",
    bodyId: 138,
    bodyName: "City Council",
    statedType: "City Council",
    snapshotId: 135640,
    sha256: "dbe3447405c8817f",
    reviewed: R2,
  },
  {
    client: "cityofrochester",
    governmentId: "131239",
    bodyId: 138,
    bodyName: "City Council Meeting",
    statedType: "City Council Meeting",
    snapshotId: 129867,
    sha256: "378d82df447a8fdd",
    reviewed: R2,
  },
  {
    client: "hollywoodfl",
    governmentId: "161586",
    bodyId: 138,
    bodyName: "Regular City Commission Meeting",
    statedType: "City Commission",
    snapshotId: 132888,
    sha256: "00a8d318275dc62d",
    reviewed: R2,
  },
  {
    client: "naperville",
    governmentId: "162299",
    bodyId: 138,
    bodyName: "City Council",
    statedType: "Primary Legislative Body - City Council",
    snapshotId: 134538,
    sha256: "ac42894114a7fb97",
    reviewed: R2,
  },
  {
    client: "hampton",
    governmentId: "136056",
    bodyId: 138,
    bodyName: "City Council Legislative Session",
    statedType: "City Council Legislative Session",
    snapshotId: 132625,
    sha256: "464459158254b4f8",
    reviewed: R2,
  },
  {
    client: "gocolumbiamo",
    governmentId: "168809",
    bodyId: 138,
    bodyName: "City Council",
    statedType: "City Council",
    snapshotId: 132515,
    sha256: "993bdd1d501a184e",
    reviewed: R2,
  },
  {
    client: "matanuska",
    governmentId: "122698",
    bodyId: 138,
    bodyName: "ASSEMBLY REGULAR MEETING",
    statedType: "Assembly Regular Meeting",
    snapshotId: 133698,
    sha256: "57bb57099c4d5745",
    reviewed: R2,
  },
  {
    client: "matanuska",
    governmentId: "122698",
    bodyId: 171,
    bodyName: "ASSEMBLY SPECIAL MEETING",
    statedType: "Special Meeting",
    snapshotId: 133698,
    sha256: "57bb57099c4d5745",
    reviewed: R2,
  },
  {
    client: "newbraunfels",
    governmentId: "176060",
    bodyId: 138,
    bodyName: "City Council",
    statedType: "City Council",
    snapshotId: 134634,
    sha256: "f80509775d370225",
    reviewed: R2,
  },
  {
    client: "cityofnorthport",
    governmentId: "161711",
    bodyId: 138,
    bodyName: "City Commission Regular Meeting",
    statedType: "City Commission",
    snapshotId: 129772,
    sha256: "21e3162b3b98026f",
    reviewed: R2,
  },
  {
    client: "napacity",
    governmentId: "123130",
    bodyId: 138,
    bodyName: "CITY COUNCIL OF THE CITY OF NAPA",
    statedType: "City Council",
    snapshotId: 134488,
    sha256: "278c4fd1a8fcced2",
    reviewed: R2,
  },
  {
    client: "cityofappleton",
    governmentId: "194227",
    bodyId: 138,
    bodyName: "Common Council",
    statedType: "Common Council",
    snapshotId: 129529,
    sha256: "7daf66e167ffdfec",
    reviewed: R2,
  },
  {
    client: "tehamacounty",
    governmentId: "193101",
    bodyId: 138,
    bodyName: "Board of Supervisors",
    statedType: "Board of Supervisors",
    snapshotId: 136193,
    sha256: "bad693a9dc390ac5",
    reviewed: R2,
  },
  {
    client: "lakehavasucity",
    governmentId: "160837",
    bodyId: 138,
    bodyName: "City Council",
    statedType: "City Council",
    snapshotId: 133176,
    sha256: "c61e2d7f20efc852",
    reviewed: R2,
  },
  {
    client: "orlandpark",
    governmentId: "124893",
    bodyId: 48,
    bodyName: "Board of Trustees",
    statedType: "LEGISLATIVE BODY",
    snapshotId: 135053,
    sha256: "67a027a52ffa7283",
    reviewed: R2,
  },
  {
    client: "olympia",
    governmentId: "176884",
    bodyId: 138,
    bodyName: "City Council",
    statedType: "City Council",
    snapshotId: 134972,
    sha256: "34c71e4467e8268a",
    reviewed: R2,
  },
  {
    client: "cityoflacrosse",
    governmentId: "205657",
    bodyId: 138,
    bodyName: "Common Council",
    statedType: "Common Council",
    snapshotId: 129690,
    sha256: "d1c8d383b8cd34e2",
    reviewed: R2,
  },
];

/**
 * Names and labels that can never be a reviewed governing body. A committee of the council is a
 * committee (official-terms.ts classifyBodies), whoever sits on it; the rest are not the elected
 * body itself. ("Commission" is not here: a Florida city commission is the governing body.)
 */
export const NOT_GOVERNING_BODY_RE =
  /committee|\bcmte\b|youth|joint|retreat|work ?session|workshop|study session|task ?force|advisory|caucus|equali[sz]ation|successor agency|housing authority|redevelopment|(closed|executive) session/i;

function clean(v: string | null): string | null {
  if (v === null) return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s === "" ? null : s;
}

/** Why a reviewed entry was not applied to a client's stored answer. */
export const REVIEWED_BODY_MISMATCHES = [
  "body_missing",
  "name_changed",
  "other_government",
  "not_governing_name",
] as const;
export type ReviewedBodyMismatch = (typeof REVIEWED_BODY_MISMATCHES)[number];

export interface ReviewedBodiesMatch {
  /** BodyIds counted as governing for this client. */
  governing: Set<number>;
  /** Entries for this client not applied, and why. */
  mismatches: { bodyId: number; reason: ReviewedBodyMismatch }[];
}

/**
 * The reviewed governing BodyIds that hold for one client's stored /bodies answer: the entry's
 * BodyId is there under exactly the reviewed name (whitespace aside), the client serves exactly
 * the entry's one government, and neither the stored name nor its type reads as a committee or
 * another non-governing body.
 */
export function reviewedGoverningBodyIds(
  client: string,
  governmentIds: readonly string[],
  bodies: readonly LegistarBody[],
  list: readonly ReviewedGoverningBody[] = REVIEWED_GOVERNING_BODIES,
): ReviewedBodiesMatch {
  const out: ReviewedBodiesMatch = { governing: new Set(), mismatches: [] };
  const byId = new Map(bodies.map((b) => [b.BodyId, b]));
  for (const e of list) {
    if (e.client !== client) continue;
    const miss = (reason: ReviewedBodyMismatch) =>
      out.mismatches.push({ bodyId: e.bodyId, reason });
    if (governmentIds.length !== 1 || governmentIds[0] !== e.governmentId) {
      miss("other_government");
      continue;
    }
    const b = byId.get(e.bodyId);
    if (!b) {
      miss("body_missing");
      continue;
    }
    const name = clean(b.BodyName);
    if (name !== clean(e.bodyName)) {
      miss("name_changed");
      continue;
    }
    if (
      NOT_GOVERNING_BODY_RE.test(name ?? "") ||
      NOT_GOVERNING_BODY_RE.test(b.BodyTypeName ?? "")
    ) {
      miss("not_governing_name");
      continue;
    }
    out.governing.add(e.bodyId);
  }
  return out;
}
