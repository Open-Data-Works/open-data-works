# Reference UI — not built, not deployed

UX examples kept from the pre-reset admin console and public scorecard (2026-10-07) to
inspire the next UI. Nothing here is part of the pnpm workspace, CI, or any deploy. The
files import things that no longer exist (for example `../lib/api.ts`); copy a piece into a
real project and adapt it rather than importing from here. The full original apps are in
git history at commit `eafa64a` (`projects/admin`, `projects/gap-map/ui`).

## admin-ui (React 18 + TanStack Table 8 + Tailwind 4)

| File                                                                         | What is worth keeping                                                                                                                                                                       |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/DataTable.tsx`                                                   | One table for every list: sorting, per-column header filters, row selection, pinned columns, bulk actions bar.                                                                              |
| `components/filters/FilterBar.tsx`, `SavedFiltersMenu.tsx` + `lib/filters/*` | A single filter model (field registry → FilterSet → TanStack column filters) shared by header filters and a filter bar, with named saved views. `registry.ts` is the per-entity field list. |
| `components/Dropdown.tsx` + `hooks/useClickOutside.ts`                       | The one dropdown primitive (open/close, outside-click, keyboard).                                                                                                                           |
| `components/Modal.tsx`, `FloatingBar.tsx`                                    | Modal shell; bottom floating action bar for selected rows.                                                                                                                                  |
| `lib/rollingPool.ts`                                                         | Bounded-concurrency worker pool that never stalls on page boundaries — refills a shared queue while workers drain it. Reusable for any client-side bulk run.                                |
| `lib/runFlow.ts`, `lib/jobTray.tsx`, `components/ProgressTray.tsx`           | Run one action over many items (fixed list or refilling sweep) and report progress in a global tray instead of per-page state.                                                              |
| `index.css`                                                                  | Admin design tokens.                                                                                                                                                                        |

## public-ui (React 18 + D3 7)

| File                | What is worth keeping                                                                                                                                                                     |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ChoroplethMap.tsx` | US state choropleth (Albers USA projection, TopoJSON from the us-atlas CDN, click-to-select).                                                                                             |
| `LedgerView.tsx`    | Scorecard UX: stat tiles, single-hue meters with the value printed beside them, category chips that carry identity by text (never color alone), a drill-down table and an evidence modal. |
| `stateNames.ts`     | State code → name map.                                                                                                                                                                    |
