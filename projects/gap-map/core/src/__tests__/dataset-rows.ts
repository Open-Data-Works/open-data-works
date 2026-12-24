// Rows for the four dataset files, for release-datasets.test.ts and export-rules.test.ts. Each source
// has a replaced load, a finished one and, for jobs, one still loading (no row_count).
export function seedDatasets(run: (sql: string) => void): void {
  const snapshot = (id: number, source: string, url: string, rowCount: number | null = 1) =>
    run(`INSERT INTO source_snapshots (id, source, source_url, r2_key, sha256, bytes, fetched_at,
                                       row_count)
         VALUES (${id}, '${source}', 'https://${url}', 'd${id}', 'd${id}', 1, '2026-11-01',
                 ${rowCount ?? "NULL"})`);

  const jobs = (snap: number, unit: string, gov: string, code: string, pay: number, flag: string) =>
    run(`INSERT INTO src_census_employment (snapshot_id, unit_id, pid6, government_id, unit_type,
           name, function_code, ft_employees, ft_payroll, ft_payroll_flag, pt_employees, pt_payroll)
         VALUES (${snap}, '${unit}', 'p', ${gov}, 'municipal', 'ONE', '${code}', 3, ${pay}, ${flag},
                 1, 2)`);
  snapshot(50, "census_employment_2022", "census.example/e");
  snapshot(51, "census_employment_2022", "census.example/e");
  snapshot(52, "census_employment_2022", "census.example/e", null);
  jobs(50, "u1", "'1'", "000", 1, "'R'");
  jobs(51, "u1", "'1'", "000", 3_172_376_719, "'R'");
  jobs(51, "u1", "'1'", "024", 5, "'A'");
  jobs(51, "u2", "NULL", "000", 0, "NULL");
  jobs(52, "u1", "'1'", "000", 9, "'R'");

  const sizes = ["1", "2", "3_4", "5p"].flatMap((s) => [`bldgs_${s}`, `units_${s}`, `value_${s}`]);
  const permits = (snap: number, period: string, level: string, reported: string) =>
    run(`INSERT INTO src_census_bps (snapshot_id, period, geo_level, fips_state, bps_id, fips_county,
           name, government_id, join_on, ${sizes.join(", ")}, rep_units_1)
         VALUES (${snap}, '${period}', '${level}', '39', '000001', '001', 'One', '1', 'place',
                 ${sizes.map(() => "2").join(", ")}, ${reported})`);
  snapshot(53, "census_bps", "census.example/so2025a.txt");
  snapshot(54, "census_bps", "census.example/so2025a.txt");
  snapshot(55, "census_bps", "census.example/co2025a.txt");
  snapshot(56, "census_bps", "census.example/pl2610c.txt");
  permits(53, "2025", "place", "9");
  permits(54, "2025", "place", "1");
  permits(55, "2025", "county", "1");
  permits(56, "2026-10", "place", "NULL");

  const water = (id: string, name: string, owner: string, gov: string, lead: string) =>
    run(`INSERT INTO src_epa_water_systems (snapshot_id, pwsid, name, state, owner_type,
           is_wholesaler, violations_5y, health_violations_5y, open_health_violations,
           lead_copper_violations_5y, lead_90th_mg_l, lead_exceedances_5y, government_id,
           match_reason)
         VALUES (57, '${id}', '${name}', 'OH', '${owner}', 0, 1, 0, 0, 0, ${lead}, 0, ${gov}, 'x')`);
  snapshot(57, "epa_sdwa", "epa.example/z");
  water("OH0000001", "ONE, CITY OF", "L", "'1'", "0.0042");
  water("OH0000002", "ROE MOBILE HOME PARK", "P", "NULL", "NULL");

  const opioid = (snap: number, row: number, kind: string, cents: number, gov: string) =>
    run(`INSERT INTO src_opioid_payments (snapshot_id, row_no, state, settlement, round_label,
           recipient_name, recipient_kind, government_id, match_status, amount_cents, amount_kind,
           allocation_share)
         VALUES (${snap}, ${row}, 'NY', 'teva', 'Round 1', 'One', 'municipal', ${gov},
                 '${gov === "NULL" ? "unmatched" : "matched"}', ${cents}, '${kind}', 0.0123456789)`);
  snapshot(58, "opioid_ny_ag_initial_payments", "ny.example/p");
  snapshot(59, "opioid_oh_distributor_payment1", "oh.example/p");
  opioid(58, 1, "paid", 100, "'1'");
  opioid(58, 2, "projected", 3_427_932_633, "'1'");
  opioid(59, 1, "computed_from_notice", 7, "NULL");
}
