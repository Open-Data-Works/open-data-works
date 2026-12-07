import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { ColumnFiltersState } from "@tanstack/react-table";
import Dropdown from "../Dropdown.js";
import { api, type SavedFilterRow } from "../../lib/api.js";
import { fromColumnFiltersState, toColumnFiltersState } from "../../lib/filters/engine.js";
import type { FilterCondition } from "../../lib/filters/types.js";

/**
 * Save/load named FilterSets for one entity (migration 0025,
 * core/src/saved-filters.ts). Persists exactly the FilterSet FilterBar/
 * DataTable already share (`fromColumnFiltersState`/`toColumnFiltersState`),
 * so a loaded filter reproduces both the bar's chips and the column-header
 * `▾` badges identically to setting it manually.
 */
export default function SavedFiltersMenu({
  entity,
  columnFilters,
  onColumnFiltersChange,
}: {
  entity: string;
  columnFilters: ColumnFiltersState;
  onColumnFiltersChange: Dispatch<SetStateAction<ColumnFiltersState>>;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<SavedFilterRow[]>([]);
  const [name, setName] = useState("");
  const [error, setError] = useState("");

  const load = () => {
    api
      .getSavedFilters(entity)
      .then((page) => setSaved(page.results))
      .catch((e: unknown) => setError(String(e)));
  };

  useEffect(() => {
    if (open) load();
  }, [open]);

  const currentSet = fromColumnFiltersState(columnFilters);

  const save = () => {
    const trimmed = name.trim();
    if (!trimmed || currentSet.length === 0) return;
    api
      .createSavedFilter({ entity, name: trimmed, filterSet: currentSet })
      .then(() => {
        setName("");
        load();
      })
      .catch((e: unknown) => setError(String(e)));
  };

  const loadFilter = (row: SavedFilterRow) => {
    try {
      const filterSet = JSON.parse(row.filter_set_json) as FilterCondition[];
      onColumnFiltersChange(toColumnFiltersState(filterSet));
      setOpen(false);
    } catch (e) {
      setError(String(e));
    }
  };

  const remove = (id: number) => {
    api
      .deleteSavedFilter(id)
      .then(load)
      .catch((e: unknown) => setError(String(e)));
  };

  return (
    <Dropdown
      open={open}
      onClose={() => setOpen(false)}
      align="right"
      panelClassName="w-64"
      trigger={
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="min-h-8 px-3 py-1 rounded-full border border-gray-700 hover:border-gray-500 text-xs text-gray-400 hover:text-gray-200"
        >
          Saved filters
        </button>
      }
    >
      <div className="flex items-center gap-1 mb-1.5">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Save current as…"
          disabled={currentSet.length === 0}
          className="flex-1 px-2 py-1 rounded bg-gray-800 border border-gray-700 text-xs disabled:opacity-40"
        />
        <button
          type="button"
          onClick={save}
          disabled={currentSet.length === 0 || !name.trim()}
          className="px-2 py-1 rounded bg-blue-700 hover:bg-blue-600 disabled:opacity-40 text-xs"
        >
          Save
        </button>
      </div>
      {error && <div className="text-xs text-red-400 px-2 py-1">{error}</div>}
      {saved.length === 0 && (
        <div className="text-xs text-gray-600 px-2 py-1">No saved filters yet.</div>
      )}
      {saved.map((row) => (
        <div key={row.id} className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => loadFilter(row)}
            title={row.name}
            className="flex-1 text-left px-2 py-1.5 rounded hover:bg-gray-800 text-xs text-gray-300 truncate"
          >
            {row.name}
          </button>
          <button
            type="button"
            onClick={() => remove(row.id)}
            title="Delete"
            className="min-w-6 min-h-6 flex items-center justify-center rounded hover:bg-gray-800 text-gray-500 hover:text-gray-300"
          >
            ×
          </button>
        </div>
      ))}
    </Dropdown>
  );
}
