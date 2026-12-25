/**
 * Four public datasets published as whole files, one nightly pack each: public jobs, building
 * permits, drinking water systems and opioid settlement payments. release-v1.ts adds them to the
 * exported tables, nightly-fingerprint.ts to the packs.
 *
 * Unlike the finance file they keep the rows we could not match to a government of the directory
 * (`government_id` is empty), so nothing is missing from a total because of our matching. Each file holds only finished loads, and only the newest load of each source file.
 * @module
 */
import { BPS_REP_COLUMNS, BPS_VALUE_COLUMNS, CENSUS_BPS_SOURCE } from "./census-bps.js";
import {
  CENSUS_EMPLOYMENT_DISCLAIMER,
  CENSUS_EMPLOYMENT_SOURCE_IDS,
  EMPLOYMENT_FLAGS,
  EMPLOYMENT_FUNCTIONS,
  isEmploymentFunction,
} from "./census-employment.js";
import { EPA_SDWA_SOURCE, LEAD_ACTION_LEVEL_MG_L } from "./epa-water.js";
import { OPIOID_SETTLEMENTS, OPIOID_SOURCES, OPIOID_SOURCE_IDS } from "./opioid-payments.js";
import type { V1Column, V1ColumnType, V1Table } from "./release-v1.js";

/** One column: its name, or [name, note], or [name, note, type]; `string` unless said. */
type ColumnSpec = string | readonly [name: string, note?: string | undefined, type?: V1ColumnType];

const columnsOf = (table: string, specs: readonly ColumnSpec[]): V1Column[] =>
  specs.map((spec) => {
    const [name, note, type = "string"] = typeof spec === "string" ? [spec] : spec;
    const column: V1Column = { name, type, from: `${table}.${name}` };
    return note === undefined ? column : { ...column, derived: note };
  });

const GOVERNMENT = [
  "government_id",
  "the directory's government; empty when we could not match the row to exactly one",
] as const;
const SNAPSHOT = ["snapshot_id", undefined, "integer"] as const;
const NEWEST =
  "Only finished loads, and only the newest load of each source file. Rows we could not match to " +
  "a government of the directory stay, with an empty `government_id`.";

const flagsOf = (kind: "reported" | "imputed"): string =>
  Object.entries(EMPLOYMENT_FLAGS)
    .filter(([, f]) => f.kind === kind)
    .map(([code]) => code)
    .join(" ");
const FLAG_NOTE =
  `Census data flag. Reported: ${flagsOf("reported")}. Imputed (estimated by Census): ` +
  `${flagsOf("imputed")}. Empty: Census gave none`;

export const V1_JOBS: V1Table = {
  name: "census_employment",
  file: "odw-jobs",
  what:
    "One row per county, city or township and job function: full-time and part-time employees and " +
    "their pay for the month of March, from the 2022 Census of Governments. Totals only, no person.",
  gate:
    `${NEWEST} The row with \`function_code\` 000 is the unit's total: do not add it to the ` +
    "others.",
  omitted: "Special districts, school districts and states, which our directory does not cover.",
  unique: ["snapshot_id", "unit_id", "function_code"],
  caution: CENSUS_EMPLOYMENT_DISCLAIMER,
  columns: [
    ...columnsOf("src_census_employment", [
      "unit_id",
      GOVERNMENT,
      SNAPSHOT,
      "unit_type",
      "name",
      ["function_code", "000 is the total of all functions"],
      ["ft_employees", "full-time employees", "integer"],
      ["ft_employees_flag", FLAG_NOTE],
      ["ft_payroll", "full-time pay for March, whole dollars", "bigint"],
      ["ft_payroll_flag", FLAG_NOTE],
      ["pt_employees", "part-time employees", "integer"],
      ["pt_employees_flag", FLAG_NOTE],
      ["pt_payroll", "part-time pay for March, whole dollars", "bigint"],
      ["pt_payroll_flag", FLAG_NOTE],
    ]),
    {
      name: "function_name",
      type: "string",
      from: "src_census_employment.function_code",
      storedAs: "worked out from `function_code`",
      derived: "Census's name for the function",
      compute: (raw) => {
        const code = String(raw["function_code"]);
        return isEmploymentFunction(code) ? EMPLOYMENT_FUNCTIONS[code] : null;
      },
    },
  ],
};

const permitNote = (column: string): string => {
  const size = column.replace(/^(rep_)?(bldgs|units|value)_/, "");
  const homes = { "1": "1 home", "2": "2 homes", "3_4": "3 or 4 homes", "5p": "5 or more homes" };
  const what = /bldgs/.test(column)
    ? "buildings"
    : /units/.test(column)
      ? "homes"
      : "construction value in dollars, of homes";
  return `${what} in buildings with ${homes[size as keyof typeof homes]}`;
};

export const V1_PERMITS: V1Table = {
  name: "census_building_permits",
  file: "odw-permits",
  what:
    "One row per permit office or county and period: new homes authorized by building permits, " +
    "from the Census Building Permits Survey. `period` is a year (YYYY) or one month (YYYY-MM).",
  gate:
    `${NEWEST} Do not add \`geo_level\` county rows to place rows: a county row counts every ` +
    "permit in the county, its places included. A place row with `fips_place` 99990 is the " +
    "county's unincorporated area, the part outside any city or town. Its `government_id` is the " +
    "county's government, and so is that of a place row with neither a place nor a town code. " +
    "Some rows are empty although a government exists: a county whose government is " +
    "merged with a city (Columbus, Georgia) or is an independent city, and a place whose code " +
    "differs between Census's permits file and its list of governments (Credit River, Minnesota).",
  omitted: "Permits for anything but new homes, which the survey does not count.",
  unique: ["snapshot_id", "fips_state", "bps_id"],
  columns: columnsOf("src_census_bps", [
    ["bps_id", "place rows: Census's 6-digit permit office id. County rows: the county FIPS code"],
    [
      "government_id",
      "the directory's government; for a county's area outside any city or town, the county; empty " +
        "when we could not match the row to exactly one",
    ],
    SNAPSHOT,
    "period",
    ["geo_level", "`place` or `county`"],
    "fips_state",
    "fips_county",
    "fips_place",
    "fips_mcd",
    "name",
    ["population", "as the permits file gives it", "integer"],
    ["join_on", "which FIPS code matched the government"],
    ["months_reported", "yearly place rows only: months the office reported, 0 to 12", "integer"],
    ["source_code", "monthly place rows only: how Census got the month"],
    "footnote_code",
    "footnote",
    ...BPS_VALUE_COLUMNS.map(
      (c): ColumnSpec => [
        c,
        `${permitNote(c)}, with Census's estimates for months not reported`,
        /value/.test(c) ? "bigint" : "integer",
      ],
    ),
    ...BPS_REP_COLUMNS.map(
      (c): ColumnSpec => [
        c,
        `${permitNote(c)}, reported months only; empty in monthly place rows`,
        /value/.test(c) ? "bigint" : "integer",
      ],
    ),
  ]),
};

export const V1_WATER: V1Table = {
  name: "epa_water_systems",
  file: "odw-water",
  what:
    "One row per active community drinking water system: who owns it, people served, violations in " +
    "five years and the newest lead result, worked out from EPA's Safe Drinking Water Act files.",
  gate:
    `${NEWEST} Privately owned systems are in the file and never matched to a government. A matched system has the government's name, sits in a county it serves and fits ` +
    "its population; that is strong evidence, not proof, that the government owns it. EPA does not " +
    "name the owner. An empty `government_id` does not say that no city, county or township owns " +
    "the system. In our check of 100 unlinked systems with a local or public-private owner, 33 " +
    "belonged to one, often under another name, such as a town's numbered water district.",
  omitted: "Contact people, who are never stored, and the single violations and samples.",
  unique: ["snapshot_id", "pwsid"],
  columns: columnsOf("src_epa_water_systems", [
    "pwsid",
    GOVERNMENT,
    SNAPSHOT,
    "name",
    "state",
    [
      "owner_type",
      "EPA's code: L local government, M public and private, P private, S state, F federal, N Native American",
    ],
    ["population_served", undefined, "integer"],
    ["service_connections", undefined, "integer"],
    [
      "source_water",
      "EPA's GW_SW_CODE: GW ground water, SW surface water. It does not say whether the system " +
        "buys its water from another one",
    ],
    ["is_wholesaler", "1 = sells water to other systems", "integer"],
    "counties_served",
    "cities_served",
    ["violations_5y", undefined, "integer"],
    ["health_violations_5y", undefined, "integer"],
    ["open_health_violations", undefined, "integer"],
    [
      "lead_copper_violations_5y",
      "Leaves out the Lead and Copper Rule Revisions (EPA rule 351, from October 2024): 12,643 " +
        "violations at 7,973 systems in EPA's file of 2026Q3, beside the 18,191 counted here. " +
        "`violations_5y` counts both",
      "integer",
    ],
    "last_health_violation",
    ["lead_90th_mg_l", `EPA's action level is ${LEAD_ACTION_LEVEL_MG_L}`, "number"],
    "lead_90th_date",
    ["lead_exceedances_5y", undefined, "integer"],
    "match_method",
    "match_reason",
    // Without the migration's comment on source_water: it lists the values of another EPA field.
  ]).map((c) => (c.name === "source_water" ? { ...c, storedAs: "TEXT" } : c)),
};

const OPIOID_STATES = OPIOID_SOURCE_IDS.map((id) => OPIOID_SOURCES[id])
  .flatMap((o) => (o.table === "recipients" ? [o.state] : []))
  .sort();

export const V1_OPIOID: V1Table = {
  name: "opioid_payments",
  file: "odw-opioid-payments",
  what:
    "One row per local government, settlement and payment round: opioid settlement money, from the " +
    `files of the publishers in ${OPIOID_STATES.join(", ")}. Other states publish no such list we ` +
    "have read, so a government that is not here may still have been paid.",
  gate:
    `${NEWEST} Read \`amount_kind\` first: \`projected\` rows are estimates or future rounds, ` +
    "never money received. Leave them out of any total of money paid.",
  omitted: "State totals from the national administrator, which are not per government.",
  unique: ["snapshot_id", "row_no"],
  columns: columnsOf("src_opioid_payments", [
    ["row_no", "the row's place in the publisher's file", "integer"],
    GOVERNMENT,
    SNAPSHOT,
    "state",
    [
      "settlement",
      Object.entries(OPIOID_SETTLEMENTS)
        .map(([id, name]) => `\`${id}\` ${name}`)
        .join("; "),
    ],
    "round_label",
    ["round_date", "as precise as the state gives it: YYYY-MM-DD, YYYY-MM or YYYY"],
    "recipient_name",
    "recipient_kind",
    "recipient_county",
    ["match_status", "`matched`, `ambiguous` (several governments fit) or `unmatched` (none)"],
    ["amount_cents", "US cents: divide by 100 for dollars", "bigint"],
    [
      "amount_kind",
      "`paid`: the publisher says it was paid. `computed_from_notice`: the government's share " +
        "times the payment notice. `projected`: never money received",
    ],
    ["allocation_share", "the government's share, 0 to 1, when the publisher gives it", "number"],
  ]),
};

export const V1_DATASETS = [V1_JOBS, V1_PERMITS, V1_WATER, V1_OPIOID] as const;
export type V1DatasetName =
  | "census_employment"
  | "census_building_permits"
  | "epa_water_systems"
  | "opioid_payments";

const quoted = (values: readonly string[]): string => values.map((v) => `'${v}'`).join(", ");

/** The finished loads of some sources: `row_count` is set when a load completes. */
const loadsSql = (sources: readonly string[]): string =>
  `source_snapshots WHERE source IN (${quoted(sources)}) AND row_count IS NOT NULL`;

/** `file`: what one source file is; a reissue has the same one. */
const DATASET_READS: Record<
  V1DatasetName,
  { stored: string; sources: readonly string[]; file: "source" | "source_url" }
> = {
  census_employment: {
    stored: "src_census_employment",
    sources: CENSUS_EMPLOYMENT_SOURCE_IDS,
    file: "source",
  },
  // One source for every permits file, so the file's address tells them apart.
  census_building_permits: {
    stored: "src_census_bps",
    sources: [CENSUS_BPS_SOURCE],
    file: "source_url",
  },
  epa_water_systems: {
    stored: "src_epa_water_systems",
    sources: [EPA_SDWA_SOURCE],
    file: "source",
  },
  opioid_payments: {
    stored: "src_opioid_payments",
    sources: OPIOID_SOURCE_IDS.filter((id) => OPIOID_SOURCES[id].table === "recipients"),
    file: "source",
  },
};

/**
 * The page query of one dataset. Its key is not an integer column, so pages walk the rowid (not
 * exported; it can change on VACUUM). The `+` keeps SQLite off the primary key's index, which would
 * read and sort a whole load for every page.
 */
export function datasetSql(table: V1Table): {
  from: string;
  where: string;
  key: string;
  cursor: true;
  select: string;
} {
  const read = DATASET_READS[table.name as V1DatasetName];
  return {
    from: `${read.stored} t`,
    where: `+t.snapshot_id IN (SELECT MAX(id) FROM ${loadsSql(read.sources)} GROUP BY ${read.file})`,
    key: "t.rowid",
    cursor: true,
    select: [
      "t.rowid cursor",
      ...table.columns.filter((c) => !c.compute).map((c) => `t.${c.name}`),
    ].join(", "),
  };
}

/** What the nightly change check reads for one dataset: its rows, matched rows and loads. */
export function datasetFingerprint(
  name: V1DatasetName,
): { key: string; table: string; column: string }[] {
  const { stored, sources } = DATASET_READS[name];
  return [
    { key: stored, table: stored, column: "snapshot_id" },
    // A new match changes a row in place, without a new load.
    {
      key: `${stored}_matched`,
      table: `${stored} WHERE government_id IS NOT NULL`,
      column: "snapshot_id",
    },
    { key: `${stored}_loads`, table: loadsSql(sources), column: "id" },
  ];
}
