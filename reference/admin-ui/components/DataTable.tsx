import {
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  flexRender,
  type Column,
  type ColumnDef,
  type ColumnFiltersState,
  type ColumnPinningState,
  type Row,
  type SortingState,
  type RowSelectionState,
} from "@tanstack/react-table";
import FloatingBar from "./FloatingBar.js";
import Dropdown from "./Dropdown.js";

/**
 * The reusable data table: give it rows + column defs, get search, per-column
 * filtering, column pinning, sorting, pagination, and multi-select with a
 * floating bulk-action bar for free. Headless (TanStack Table under the hood)
 * so it renders in this app's existing Tailwind look rather than importing a
 * competing design system.
 *
 * Scope is deliberately client-side only: it sorts/searches/filters/paginates
 * whatever `data` it's given. Whether that's one server page or the full
 * matching dataset (via a caller-side fetch-everything loop, e.g.
 * `api.getAllGovUnits`) is the caller's call — this component doesn't know or
 * care, same as before.
 */

// Per-column opt-in filter config. A column with no `filterVariant` gets no
// header filter control at all — this is deliberately opt-in, not automatic,
// since not every column has a meaningful finite value set (e.g. a URL).
declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData, TValue> {
    /** "select" auto-derives (or uses `filterOptions`) a multi-select popover; omit for no filter. */
    filterVariant?: "select";
    /** Static option list — skips sampling `data` for columns with a known, fixed vocabulary. */
    filterOptions?: string[];
  }
}

function multiSelectFilterFn<T>(row: Row<T>, columnId: string, filterValue: string[]): boolean {
  if (!filterValue || filterValue.length === 0) return true;
  return filterValue.includes(String(row.getValue(columnId)));
}

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 50;
// Big enough for a thumb on a tablet, not just a mouse pointer — the whole
// reason "Search this page" style controls kept getting missed.
const TAP_TARGET = "min-w-11 min-h-11";

export interface DataTableProps<T> {
  data: T[];
  columns: ColumnDef<T>[];
  getRowId: (row: T) => string;
  loading?: boolean;
  emptyMessage?: string;
  /** Omit to hide the search box entirely. */
  searchPlaceholder?: string;
  /** Presence of this prop is what turns on the select column + floating bulk-action bar. */
  bulkActions?: (selected: T[], helpers: { clearSelection: () => void }) => ReactNode;
  /** Column ids pinned to the left on first render; the user can unpin/repin from there. */
  defaultPinnedColumns?: string[];
  /**
   * Pass both together to share filter state with an external FilterBar
   * (lib/filters) — the same `ColumnFiltersState` the per-column header
   * dropdowns already read/write, just lifted to the caller. Omit both to
   * keep the previous fully-internal behavior.
   */
  columnFilters?: ColumnFiltersState;
  onColumnFiltersChange?: Dispatch<SetStateAction<ColumnFiltersState>>;
}

export default function DataTable<T>({
  data,
  columns,
  getRowId,
  loading = false,
  emptyMessage = "No rows to show.",
  searchPlaceholder,
  bulkActions,
  defaultPinnedColumns = [],
  columnFilters: controlledColumnFilters,
  onColumnFiltersChange: controlledOnColumnFiltersChange,
}: DataTableProps<T>) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [rawSearch, setRawSearch] = useState("");
  const [globalFilter, setGlobalFilter] = useState("");
  const [internalColumnFilters, setInternalColumnFilters] = useState<ColumnFiltersState>([]);
  const columnFilters = controlledColumnFilters ?? internalColumnFilters;
  const setColumnFilters = controlledOnColumnFiltersChange ?? setInternalColumnFilters;
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [columnPinning, setColumnPinning] = useState<ColumnPinningState>({
    left: defaultPinnedColumns,
  });
  const [openFilterId, setOpenFilterId] = useState<string | null>(null);

  // Debounced separately from the input's own value so typing itself never
  // stutters — re-scanning tens of thousands of rows per keystroke is real
  // cost, filtering only needs to happen a few times a second at most.
  useEffect(() => {
    const t = setTimeout(() => setGlobalFilter(rawSearch), 200);
    return () => clearTimeout(t);
  }, [rawSearch]);

  const selectColumn = useMemo<ColumnDef<T>>(
    () => ({
      id: "__select__",
      header: ({ table }) => (
        <input
          type="checkbox"
          aria-label="Select all rows"
          checked={table.getIsAllRowsSelected()}
          ref={(el) => {
            if (el)
              el.indeterminate = table.getIsSomeRowsSelected() && !table.getIsAllRowsSelected();
          }}
          onChange={table.getToggleAllRowsSelectedHandler()}
          className="accent-emerald-600"
        />
      ),
      cell: ({ row }) => (
        <input
          type="checkbox"
          aria-label="Select row"
          checked={row.getIsSelected()}
          onChange={row.getToggleSelectedHandler()}
          className="accent-emerald-600"
        />
      ),
      enableSorting: false,
      size: 32,
    }),
    [],
  );

  // Auto-wire the multi-select filterFn for any column that opted into
  // `meta.filterVariant: "select"` without the caller having to know or care
  // that a custom filterFn is what makes "value in this checked-off list"
  // matching work.
  const processedColumns = useMemo(
    () =>
      columns.map((col) =>
        col.meta?.filterVariant === "select" && !col.filterFn
          ? { ...col, filterFn: multiSelectFilterFn<T> }
          : col,
      ),
    [columns],
  );

  const allColumns = useMemo(
    () => (bulkActions ? [selectColumn, ...processedColumns] : processedColumns),
    [bulkActions, processedColumns, selectColumn],
  );

  const table = useReactTable({
    data,
    columns: allColumns,
    getRowId,
    state: { sorting, globalFilter, columnFilters, rowSelection, columnPinning },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    onColumnFiltersChange: setColumnFilters,
    onRowSelectionChange: setRowSelection,
    onColumnPinningChange: setColumnPinning,
    enableRowSelection: !!bulkActions,
    initialState: { pagination: { pageSize: DEFAULT_PAGE_SIZE } },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  });

  // Filters changing out from under the current page (e.g. a search narrows
  // the result set to 2 rows while sitting on page 5) must not leave the user
  // staring at an empty page — v8 doesn't always do this for you.
  useEffect(() => {
    table.setPageIndex(0);
  }, [globalFilter, columnFilters]);

  const selectedRows = table.getSelectedRowModel().rows.map((r) => r.original);
  const { rows } = table.getRowModel();
  const pageCount = table.getPageCount();
  const pageIndex = table.getState().pagination.pageIndex;

  return (
    <div className="space-y-3">
      {searchPlaceholder ? (
        <input
          value={rawSearch}
          onChange={(e) => setRawSearch(e.target.value)}
          placeholder={searchPlaceholder}
          className={`px-3 py-1.5 rounded bg-gray-800 border border-gray-700 text-sm w-64 ${TAP_TARGET}`}
        />
      ) : null}

      <div className="overflow-auto rounded-lg border border-gray-800 max-h-[70vh]">
        <table className="w-full text-sm border-separate border-spacing-0">
          <thead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="text-left text-xs text-gray-600 bg-gray-900">
                {hg.headers.map((h) => {
                  const pinned = h.column.getIsPinned();
                  const canFilter = h.column.columnDef.meta?.filterVariant === "select";
                  return (
                    <th
                      key={h.id}
                      className={`p-3 border-b border-gray-800 sticky top-0 bg-gray-900 z-10 ${
                        pinned ? "sticky left-0 z-20" : ""
                      }`}
                      style={pinned ? { left: h.column.getStart("left") } : undefined}
                    >
                      <div className="flex items-center gap-1">
                        {h.isPlaceholder ? null : h.column.getCanSort() ? (
                          <button
                            type="button"
                            onClick={h.column.getToggleSortingHandler()}
                            className="flex items-center gap-1 hover:text-gray-300"
                          >
                            {flexRender(h.column.columnDef.header, h.getContext())}
                            {h.column.getIsSorted() === "asc" && <span>▲</span>}
                            {h.column.getIsSorted() === "desc" && <span>▼</span>}
                          </button>
                        ) : (
                          flexRender(h.column.columnDef.header, h.getContext())
                        )}

                        <button
                          type="button"
                          onClick={() => h.column.pin(pinned ? false : "left")}
                          title={pinned ? "Unpin column" : "Pin column"}
                          className={`${TAP_TARGET} flex items-center justify-center rounded hover:bg-gray-800 text-[11px] ${
                            pinned ? "text-emerald-400" : "text-gray-700 hover:text-gray-400"
                          }`}
                        >
                          {pinned ? "Unpin" : "Pin"}
                        </button>

                        {canFilter && (
                          <ColumnFilterButton
                            column={h.column}
                            data={data}
                            open={openFilterId === h.column.id}
                            onToggle={() =>
                              setOpenFilterId((cur) => (cur === h.column.id ? null : h.column.id))
                            }
                          />
                        )}
                      </div>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-gray-900">
            {rows.map((row) => (
              <tr key={row.id} className="hover:bg-gray-900/50">
                {row.getVisibleCells().map((cell) => {
                  const pinned = cell.column.getIsPinned();
                  return (
                    <td
                      key={cell.id}
                      className={`p-3 bg-gray-950 ${pinned ? "sticky left-0 z-10 bg-gray-950" : ""}`}
                      style={pinned ? { left: cell.column.getStart("left") } : undefined}
                    >
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  );
                })}
              </tr>
            ))}
            {rows.length === 0 && !loading && (
              <tr>
                <td colSpan={allColumns.length} className="p-8 text-center text-gray-600 text-sm">
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>

        {bulkActions && (
          <FloatingBar visible={selectedRows.length > 0}>
            <div className="flex items-center gap-3">
              <span className="text-xs text-gray-400 whitespace-nowrap">
                {selectedRows.length} selected
              </span>
              <div className="flex items-center gap-2">
                {bulkActions(selectedRows, { clearSelection: () => setRowSelection({}) })}
              </div>
            </div>
          </FloatingBar>
        )}
      </div>

      <div className="flex items-center justify-between gap-4 text-xs text-gray-500">
        <div>
          Showing {rows.length === 0 ? 0 : pageIndex * table.getState().pagination.pageSize + 1}–
          {pageIndex * table.getState().pagination.pageSize + rows.length} of{" "}
          {table.getFilteredRowModel().rows.length}
          {data.length !== table.getFilteredRowModel().rows.length && ` (of ${data.length} loaded)`}
        </div>
        <div className="flex items-center gap-2">
          <select
            value={table.getState().pagination.pageSize}
            onChange={(e) => table.setPageSize(Number(e.target.value))}
            className={`bg-gray-800 border border-gray-700 rounded px-2 py-1 ${TAP_TARGET}`}
          >
            {PAGE_SIZE_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n} / page
              </option>
            ))}
          </select>
          <button
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
            className={`${TAP_TARGET} rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-40 px-2`}
          >
            Prev
          </button>
          <span className="tabular-nums whitespace-nowrap">
            Page {pageCount === 0 ? 0 : pageIndex + 1} of {pageCount}
          </span>
          <button
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
            className={`${TAP_TARGET} rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-40 px-2`}
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}

function ColumnFilterButton<T>({
  column,
  data,
  open,
  onToggle,
}: {
  column: Column<T, unknown>;
  data: T[];
  open: boolean;
  onToggle: () => void;
}) {
  // Sampled from the loaded data (a full pass, memoized on `data` — so it's
  // paid once per load/merge, never per keystroke), unless the column
  // supplies a fixed vocabulary via `meta.filterOptions`.
  const options = useMemo(() => {
    const staticOptions = column.columnDef.meta?.filterOptions;
    if (staticOptions) return staticOptions;
    const values = new Set<string>();
    for (const row of data) {
      const v = column.accessorFn?.(row, 0) ?? (row as Record<string, unknown>)[column.id];
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        if (v !== "") values.add(String(v));
      }
    }
    return [...values].sort();
  }, [data, column]);

  const selected = (column.getFilterValue() as string[] | undefined) ?? [];

  const toggleValue = (value: string) => {
    const next = selected.includes(value)
      ? selected.filter((v) => v !== value)
      : [...selected, value];
    column.setFilterValue(next.length > 0 ? next : undefined);
  };

  return (
    <Dropdown
      open={open}
      onClose={onToggle}
      panelClassName="w-48 max-h-64 overflow-auto"
      trigger={
        <button
          type="button"
          onClick={onToggle}
          title="Filter this column"
          className={`${TAP_TARGET} flex items-center justify-center rounded hover:bg-gray-800 text-[11px] ${
            selected.length > 0 ? "text-blue-400" : "text-gray-700 hover:text-gray-400"
          }`}
        >
          {selected.length > 0 ? `▾${selected.length}` : "▾"}
        </button>
      }
    >
      {options.length === 0 && (
        <div className="text-xs text-gray-600 px-2 py-1">No values loaded yet</div>
      )}
      {options.map((opt) => (
        <label
          key={opt}
          className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-gray-800 text-xs font-normal text-gray-300 cursor-pointer"
        >
          <input
            type="checkbox"
            checked={selected.includes(opt)}
            onChange={() => toggleValue(opt)}
            className="accent-emerald-600"
          />
          {opt}
        </label>
      ))}
      {selected.length > 0 && (
        <button
          onClick={() => column.setFilterValue(undefined)}
          className="w-full text-left px-2 py-1.5 rounded hover:bg-gray-800 text-xs text-gray-500"
        >
          Clear
        </button>
      )}
    </Dropdown>
  );
}
