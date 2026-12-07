/**
 * One filter condition: "field is any of values" — the same "checked-off
 * list" semantics DataTable's column-filter popover already uses (see
 * DataTable.tsx's multiSelectFilterFn). A FilterSet is a flat, AND-only list
 * of these — no OR/grouping, by design (see .claude/skills/add-filterable-page).
 */
export interface FilterCondition {
  id: string;
  field: string;
  values: string[];
}

export type FilterSet = FilterCondition[];
