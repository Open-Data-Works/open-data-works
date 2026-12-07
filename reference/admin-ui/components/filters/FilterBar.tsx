import { useMemo, useState, type Dispatch, type SetStateAction } from "react";
import type { ColumnFiltersState } from "@tanstack/react-table";
import Dropdown from "../Dropdown.js";
import { resolveFieldOptions, type FilterField } from "../../lib/filters/registry.js";
import {
  fromColumnFiltersState,
  toColumnFiltersState,
  upsertCondition,
  removeCondition,
} from "../../lib/filters/engine.js";

type Menu = { stage: "fields" } | { stage: "values"; fieldId: string };

/**
 * The "+ Add filter" bar: a removable chip per active condition, plus a
 * cascading field -> values menu to add one. Reads/writes the exact same
 * `ColumnFiltersState` DataTable's per-column header dropdown does (passed
 * down as `columnFilters`/`onColumnFiltersChange`, shared with the same
 * DataTable instance) — a condition added here shows up as a `▾1` badge on
 * its column, and vice versa. See core/src/saved-filters.ts for persistence.
 */
export default function FilterBar<T>({
  fields,
  data,
  columnFilters,
  onColumnFiltersChange,
}: {
  fields: FilterField<T>[];
  data: T[];
  columnFilters: ColumnFiltersState;
  onColumnFiltersChange: Dispatch<SetStateAction<ColumnFiltersState>>;
}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const filterSet = useMemo(() => fromColumnFiltersState(columnFilters), [columnFilters]);

  const activeField =
    menu?.stage === "values" ? fields.find((f) => f.id === menu.fieldId) : undefined;
  const activeCondition = activeField
    ? filterSet.find((c) => c.field === activeField.id)
    : undefined;
  const activeOptions = activeField ? resolveFieldOptions(activeField, data) : [];

  const toggleValue = (fieldId: string, value: string) => {
    const current = filterSet.find((c) => c.field === fieldId)?.values ?? [];
    const nextValues = current.includes(value)
      ? current.filter((v) => v !== value)
      : [...current, value];
    const nextSet =
      nextValues.length > 0
        ? upsertCondition(filterSet, { id: fieldId, field: fieldId, values: nextValues })
        : removeCondition(filterSet, fieldId);
    onColumnFiltersChange(toColumnFiltersState(nextSet));
  };

  const clearField = (fieldId: string) => {
    onColumnFiltersChange(toColumnFiltersState(removeCondition(filterSet, fieldId)));
  };

  return (
    <div className="flex items-center gap-2 flex-wrap">
      {filterSet.map((condition) => {
        const field = fields.find((f) => f.id === condition.field);
        if (!field) return null;
        return (
          <div
            key={condition.field}
            className="flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full bg-gray-800 border border-gray-700 text-xs"
          >
            <button
              type="button"
              onClick={() => setMenu({ stage: "values", fieldId: field.id })}
              className="hover:text-blue-400"
            >
              <span className="text-gray-400">{field.label}:</span>{" "}
              <span className="text-gray-100">{condition.values.join(", ")}</span>
            </button>
            <button
              type="button"
              onClick={() => clearField(field.id)}
              title={`Remove ${field.label} filter`}
              className="min-w-6 min-h-6 flex items-center justify-center rounded-full hover:bg-gray-700 text-gray-500 hover:text-gray-300"
            >
              ×
            </button>
          </div>
        );
      })}

      <Dropdown
        open={menu !== null}
        onClose={() => setMenu(null)}
        panelClassName="w-56 max-h-72 overflow-auto"
        trigger={
          <button
            type="button"
            onClick={() => setMenu((cur) => (cur ? null : { stage: "fields" }))}
            className="min-h-8 px-3 py-1 rounded-full border border-dashed border-gray-700 hover:border-gray-500 text-xs text-gray-400 hover:text-gray-200"
          >
            + Add filter
          </button>
        }
      >
        {menu?.stage === "fields" &&
          fields.map((field) => (
            <button
              type="button"
              key={field.id}
              onClick={() => setMenu({ stage: "values", fieldId: field.id })}
              className="w-full text-left px-2 py-1.5 rounded hover:bg-gray-800 text-xs text-gray-300 flex items-center justify-between gap-2"
            >
              {field.label}
              {filterSet.some((c) => c.field === field.id) && (
                <span className="text-blue-400">●</span>
              )}
            </button>
          ))}

        {activeField && (
          <>
            <button
              type="button"
              onClick={() => setMenu({ stage: "fields" })}
              className="w-full text-left px-2 py-1 rounded hover:bg-gray-800 text-[11px] text-gray-500 mb-1"
            >
              ← {activeField.label}
            </button>
            {activeOptions.length === 0 && (
              <div className="text-xs text-gray-600 px-2 py-1">No values loaded yet</div>
            )}
            {activeOptions.map((opt) => (
              <label
                key={opt}
                className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-gray-800 text-xs font-normal text-gray-300 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={(activeCondition?.values ?? []).includes(opt)}
                  onChange={() => toggleValue(activeField.id, opt)}
                  className="accent-emerald-600"
                />
                {opt}
              </label>
            ))}
            {activeCondition && activeCondition.values.length > 0 && (
              <button
                type="button"
                onClick={() => clearField(activeField.id)}
                className="w-full text-left px-2 py-1.5 rounded hover:bg-gray-800 text-xs text-gray-500"
              >
                Clear
              </button>
            )}
          </>
        )}
      </Dropdown>
    </div>
  );
}
