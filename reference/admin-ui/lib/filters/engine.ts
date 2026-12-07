import type { ColumnFiltersState } from "@tanstack/react-table";
import type { FilterCondition, FilterSet } from "./types.js";

/**
 * Bridges a FilterSet onto TanStack's ColumnFiltersState — the shape
 * DataTable's `getFilteredRowModel` actually reads to filter rows, and the
 * per-column header dropdown already writes via `column.setFilterValue`.
 * Empty-value conditions are dropped rather than sent as a no-op filter, same
 * as `ColumnFilterButton.setFilterValue(undefined)` today.
 */
export function toColumnFiltersState(filters: FilterSet): ColumnFiltersState {
  return filters.filter((c) => c.values.length > 0).map((c) => ({ id: c.field, value: c.values }));
}

/** The reverse — reads DataTable's live filter state back out as a FilterSet, for FilterBar's chips. */
export function fromColumnFiltersState(columnFilters: ColumnFiltersState): FilterSet {
  return columnFilters.map((cf) => ({
    id: cf.id,
    field: cf.id,
    values: Array.isArray(cf.value) ? (cf.value as string[]) : [],
  }));
}

/** Adds a condition for `field`, or replaces the existing one — a field appears at most once. */
export function upsertCondition(filters: FilterSet, condition: FilterCondition): FilterSet {
  const idx = filters.findIndex((c) => c.field === condition.field);
  if (idx === -1) return [...filters, condition];
  const next = [...filters];
  next[idx] = condition;
  return next;
}

export function removeCondition(filters: FilterSet, field: string): FilterSet {
  return filters.filter((c) => c.field !== field);
}
