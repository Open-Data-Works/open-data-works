import type { GovUnitRow } from "../api.js";

/**
 * A filterable field: how to read its value off a row, and its value
 * vocabulary — a fixed list (`options`), or omitted to sample distinct values
 * from loaded data (see `resolveFieldOptions` below, the same approach
 * DataTable's column-filter popover already uses).
 *
 * This is the single registry both entry points read from: DataTable's
 * per-column header dropdown (via `meta.filterFieldId`, DataTable.tsx) and
 * the FilterBar's "+ Add filter" menu (FilterBar.tsx). Adding a field here
 * makes it filterable from both without touching either component.
 */
export interface FilterField<T> {
  id: string;
  label: string;
  accessor: (row: T) => string | null | undefined;
  options?: string[];
}

export function resolveFieldOptions<T>(field: FilterField<T>, data: T[]): string[] {
  if (field.options) return field.options;
  const values = new Set<string>();
  for (const row of data) {
    const v = field.accessor(row);
    if (v !== null && v !== undefined && v !== "") values.add(v);
  }
  return [...values].sort();
}

export function getFilterField<T>(
  fields: FilterField<T>[],
  id: string,
): FilterField<T> | undefined {
  return fields.find((f) => f.id === id);
}

// The 6 category-extraction flows sharing the portal/direct_document/
// unresolved/unreachable/no_evidence vocabulary (meetings_extraction is the
// exception — see GovUnits.tsx's CATEGORY_STATUS_STYLE comment). This mirrors
// that same split; the underlying taxonomy's single source of truth is
// CIVIC_CATEGORIES (core/src/ledger.ts) — these are UI filter-vocabulary
// labels, kept in sync with it by convention, same as GovUnits.tsx's CATEGORIES.
const CATEGORY_STATUS_OPTIONS = [
  "portal",
  "direct_document",
  "unresolved",
  "unreachable",
  "no_evidence",
  "not_attempted",
];
const MEETINGS_STATUS_OPTIONS = [
  "resolved",
  "unresolved",
  "unreachable",
  "no_evidence",
  "not_attempted",
];

/** Filterable fields for the gov_units entity — GovUnits.tsx's DataTable + FilterBar. */
export const GOV_UNIT_FILTER_FIELDS: FilterField<GovUnitRow>[] = [
  { id: "gov_type", label: "Type", accessor: (r) => r.gov_type },
  { id: "state", label: "State", accessor: (r) => r.state },
  {
    id: "website_url",
    label: "Website",
    accessor: (r) => (r.website_url ? "has_website" : "no_website"),
    options: ["has_website", "no_website"],
  },
  {
    id: "sitemap_status",
    label: "Sitemap status",
    accessor: (r) => r.sitemap_status ?? "not_attempted",
    options: ["found", "no_sitemap", "unreachable", "manual_override", "not_attempted"],
  },
  {
    id: "meetings_status",
    label: "Meetings",
    accessor: (r) => r.meetings_status ?? "not_attempted",
    options: MEETINGS_STATUS_OPTIONS,
  },
  {
    id: "budget_status",
    label: "Budget/finance",
    accessor: (r) => r.budget_status ?? "not_attempted",
    options: CATEGORY_STATUS_OPTIONS,
  },
  {
    id: "ordinances_status",
    label: "Ordinances/code",
    accessor: (r) => r.ordinances_status ?? "not_attempted",
    options: CATEGORY_STATUS_OPTIONS,
  },
  {
    id: "elections_status",
    label: "Elections",
    accessor: (r) => r.elections_status ?? "not_attempted",
    options: CATEGORY_STATUS_OPTIONS,
  },
  {
    id: "permits_status",
    label: "Permits/licensing",
    accessor: (r) => r.permits_status ?? "not_attempted",
    options: CATEGORY_STATUS_OPTIONS,
  },
  {
    id: "records_status",
    label: "Public records",
    accessor: (r) => r.records_status ?? "not_attempted",
    options: CATEGORY_STATUS_OPTIONS,
  },
  {
    id: "notices_status",
    label: "Notices/news",
    accessor: (r) => r.notices_status ?? "not_attempted",
    options: CATEGORY_STATUS_OPTIONS,
  },
];
