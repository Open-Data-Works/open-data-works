import { useEffect, useState } from "react";
import { STATE_NAMES } from "../utils/stateNames.js";

// Civic Ledger (ADR 0019 phase 2) — the public scorecard over every
// general-purpose US government: which civic essentials (meetings, budgets,
// ordinances, …) are findable on each government's own website.
//
// Dataviz notes: this is a stat-tile + table page, not a plot. Magnitude uses
// ONE hue (the site's emerald) as a meter with the value always printed in
// text tokens beside it; category identity is carried by chip text labels,
// never color alone.

interface LedgerCategory {
  id: string;
  label: string;
  description: string;
}

interface LedgerStateRow {
  state: string;
  total_units: number;
  scanned_units: number;
  sitemap_units: number;
  category_hits_total: number;
  categories: Record<string, number>;
  avg_score_pct: number;
}

interface LedgerNational {
  total_units: number;
  scanned_units: number;
  sitemap_units: number;
  category_hits_total: number;
  avg_score_pct: number;
}

interface LedgerResponse {
  national: LedgerNational;
  states: LedgerStateRow[];
  categories: LedgerCategory[];
}

interface LedgerUnit {
  gov_unit_id: string;
  name: string;
  gov_type: string;
  population: number | null;
  website_url: string | null;
  has_sitemap: boolean;
  categories: string[];
  score_pct: number;
}

interface Scorecard {
  unit: {
    gov_unit_id: string;
    name: string;
    gov_type: string;
    state: string;
    population: number | null;
    county_area_name: string | null;
    website_url: string | null;
  };
  latestCheck: {
    status: string;
    sitemap_url: string | null;
    url_count: number | null;
    checked_at: string;
  } | null;
  categories: {
    category: string;
    label: string;
    description: string;
    present: boolean;
    evidence: { url: string; pattern: string }[];
  }[];
  categoriesPresent: number;
  scorePct: number;
}

export default function LedgerView({
  apiBase,
  selectedState: controlledState,
  onSelectedStateChange,
}: {
  apiBase: string;
  /** Controlled selection (e.g. driven by the choropleth map above). Omit to manage internally. */
  selectedState?: string | null;
  onSelectedStateChange?: (state: string | null) => void;
}) {
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [internalState, setInternalState] = useState<string | null>(null);
  const selectedState = controlledState !== undefined ? controlledState : internalState;
  const setSelectedState = onSelectedStateChange ?? setInternalState;
  const [units, setUnits] = useState<LedgerUnit[]>([]);
  const [unitsLoading, setUnitsLoading] = useState(false);
  const [scorecard, setScorecard] = useState<Scorecard | null>(null);

  useEffect(() => {
    fetch(`${apiBase}/v1/ledger`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<LedgerResponse>;
      })
      .then(setData)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [apiBase]);

  useEffect(() => {
    if (!selectedState) {
      setUnits([]);
      return;
    }
    setUnitsLoading(true);
    fetch(`${apiBase}/v1/ledger/units?state=${selectedState}&limit=100`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<{ units: LedgerUnit[] }>;
      })
      .then((body) => setUnits(body.units))
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setUnitsLoading(false));
  }, [apiBase, selectedState]);

  const openScorecard = (id: string) => {
    fetch(`${apiBase}/v1/ledger/units/${encodeURIComponent(id)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<Scorecard>;
      })
      .then(setScorecard)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };

  if (error) {
    return (
      <div className="rounded-xl border border-red-900/50 bg-red-950/20 p-6 text-sm text-red-400">
        Failed to load the Civic Ledger: {error}
      </div>
    );
  }
  if (!data) {
    return <div className="p-12 text-center text-gray-500">Loading Civic Ledger…</div>;
  }

  const { national, states, categories } = data;
  const scannedPct =
    national.total_units > 0 ? (national.scanned_units / national.total_units) * 100 : 0;

  return (
    <div className="space-y-6">
      {/* Stat tiles — the headline numbers */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile
          label="Governments"
          value={national.total_units.toLocaleString()}
          sub="counties, cities, townships"
        />
        <StatTile
          label="Scanned"
          value={national.scanned_units.toLocaleString()}
          sub={`${scannedPct.toFixed(1)}% of all governments`}
        />
        <StatTile
          label="Sitemaps found"
          value={national.sitemap_units.toLocaleString()}
          sub="scorable websites"
        />
        <StatTile
          label="Avg completeness"
          value={`${national.avg_score_pct.toFixed(1)}%`}
          sub={`of ${categories.length} civic essentials`}
          accent
        />
      </div>

      {national.scanned_units === 0 && (
        <div className="rounded-xl border border-yellow-800/40 bg-yellow-950/20 px-4 py-3 text-sm text-yellow-500">
          <span className="font-semibold">Cataloging hasn&apos;t started</span> — the denominator is
          loaded, but no government websites have been scanned yet. Scores appear as scans run.
        </div>
      )}

      {/* Per-state table */}
      <div className="overflow-x-auto rounded-xl bg-gray-900">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-800 text-left text-xs uppercase tracking-wider text-gray-400">
              <th className="px-4 py-3">State</th>
              <th className="px-4 py-3 text-right">Governments</th>
              <th className="px-4 py-3 text-right">Scanned</th>
              <th className="px-4 py-3 text-right">Sitemaps</th>
              <th className="px-4 py-3">Avg completeness</th>
            </tr>
          </thead>
          <tbody>
            {states.map((row) => (
              <tr
                key={row.state}
                className={`cursor-pointer border-b border-gray-800/50 transition-colors hover:bg-gray-800/50 ${
                  selectedState === row.state ? "bg-gray-800" : ""
                }`}
                onClick={() => setSelectedState(selectedState === row.state ? null : row.state)}
              >
                <td className="px-4 py-3">
                  <span className="font-mono font-medium">{row.state}</span>
                  {STATE_NAMES[row.state] && (
                    <span className="ml-2 text-xs text-gray-500">{STATE_NAMES[row.state]}</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right tabular-nums text-gray-300">
                  {row.total_units.toLocaleString()}
                </td>
                <td className="px-4 py-3 text-right tabular-nums text-gray-300">
                  {row.scanned_units.toLocaleString()}
                </td>
                <td className="px-4 py-3 text-right tabular-nums text-gray-300">
                  {row.sitemap_units.toLocaleString()}
                </td>
                <td className="px-4 py-3">
                  <Meter pct={row.avg_score_pct} />
                </td>
              </tr>
            ))}
            {states.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-gray-600">
                  No governments loaded yet — the Census denominator populates this table.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Drill-down: one state's governments */}
      {selectedState && (
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold uppercase tracking-widest text-gray-400">
              Governments — <span className="font-mono text-white">{selectedState}</span>
              <span className="ml-2 text-xs font-normal normal-case tracking-normal text-gray-600">
                best-covered first · top 100
              </span>
            </h2>
            <button
              onClick={() => setSelectedState(null)}
              className="text-xs text-gray-500 transition-colors hover:text-gray-300"
            >
              ✕ Clear
            </button>
          </div>
          {unitsLoading ? (
            <div className="p-8 text-center text-gray-500">Loading…</div>
          ) : (
            <div className="max-h-[480px] overflow-y-auto rounded-xl bg-gray-900">
              <table className="w-full text-sm">
                <tbody>
                  {units.map((u) => (
                    <tr
                      key={u.gov_unit_id}
                      className="cursor-pointer border-b border-gray-800/50 transition-colors hover:bg-gray-800/50"
                      onClick={() => openScorecard(u.gov_unit_id)}
                    >
                      <td className="px-4 py-3">
                        <div className="font-medium">{u.name}</div>
                        <div className="text-xs text-gray-500">
                          {u.gov_type}
                          {u.population !== null && ` · pop ${u.population.toLocaleString()}`}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {categories.map((cat) => (
                            <Chip
                              key={cat.id}
                              label={cat.label}
                              present={u.categories.includes(cat.id)}
                            />
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span className="tabular-nums font-semibold text-gray-200">
                          {u.categories.length}/{categories.length}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {units.length === 0 && (
                    <tr>
                      <td className="px-4 py-8 text-center text-gray-600">
                        No governments found for this state.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Scorecard modal */}
      {scorecard && <ScorecardModal scorecard={scorecard} onClose={() => setScorecard(null)} />}
    </div>
  );
}

function StatTile({
  label,
  value,
  sub,
  accent = false,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: boolean;
}) {
  return (
    <div className="rounded-xl bg-gray-900 px-4 py-3">
      <div
        className={`text-2xl font-bold tabular-nums ${accent ? "text-emerald-400" : "text-gray-100"}`}
      >
        {value}
      </div>
      <div className="text-xs uppercase tracking-wide text-gray-400">{label}</div>
      {sub && <div className="mt-0.5 text-xs text-gray-600">{sub}</div>}
    </div>
  );
}

/** Single-hue magnitude meter; the value is always printed as text beside it. */
function Meter({ pct }: { pct: number }) {
  return (
    <div className="flex items-center gap-2" title={`${pct.toFixed(1)}% average completeness`}>
      <div className="h-2 w-36 overflow-hidden rounded-full bg-gray-700">
        <div
          className="h-full rounded-full bg-emerald-500"
          style={{ width: `${Math.min(pct, 100)}%` }}
        />
      </div>
      <span className="text-xs tabular-nums text-gray-400">{pct.toFixed(1)}%</span>
    </div>
  );
}

/** Category presence chip — identity by text label, never color alone. */
function Chip({ label, present }: { label: string; present: boolean }) {
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[10px] leading-4 ${
        present
          ? "bg-emerald-950 text-emerald-300 ring-1 ring-emerald-800"
          : "text-gray-600 ring-1 ring-gray-800"
      }`}
    >
      {label}
    </span>
  );
}

function ScorecardModal({ scorecard, onClose }: { scorecard: Scorecard; onClose: () => void }) {
  const { unit, latestCheck, categories, categoriesPresent, scorePct } = scorecard;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-gray-800 bg-gray-900 p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h3 className="text-lg font-bold">{unit.name}</h3>
            <div className="mt-0.5 text-xs text-gray-500">
              {unit.gov_type} · {unit.state}
              {unit.county_area_name && ` · ${unit.county_area_name}`}
              {unit.population !== null && ` · pop ${unit.population.toLocaleString()}`}
            </div>
            {unit.website_url && (
              <a
                href={unit.website_url}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-block text-xs text-gray-400 underline decoration-dotted hover:text-gray-200"
              >
                {unit.website_url} ↗
              </a>
            )}
          </div>
          <button onClick={onClose} className="text-gray-500 transition-colors hover:text-gray-300">
            ✕
          </button>
        </div>

        <div className="mb-4 flex items-center gap-3 rounded-lg bg-gray-950 px-4 py-3">
          <span className="text-3xl font-bold tabular-nums text-emerald-400">
            {categoriesPresent}/{categories.length}
          </span>
          <div className="text-xs text-gray-400">
            civic essentials findable
            <div className="text-gray-600">{scorePct.toFixed(1)}% complete</div>
          </div>
          {latestCheck && (
            <div className="ml-auto text-right text-xs text-gray-600">
              sitemap: {latestCheck.status}
              {latestCheck.url_count !== null &&
                ` · ${latestCheck.url_count.toLocaleString()} URLs`}
              <div>checked {latestCheck.checked_at.slice(0, 10)}</div>
            </div>
          )}
        </div>

        <ul className="space-y-2">
          {categories.map((cat) => (
            <li key={cat.category} className="rounded-lg bg-gray-950 px-4 py-3">
              <div className="flex items-center gap-2">
                <span className={cat.present ? "text-emerald-400" : "text-gray-700"}>
                  {cat.present ? "●" : "○"}
                </span>
                <span className="text-sm font-medium">{cat.label}</span>
                <span className="ml-auto text-xs text-gray-600">{cat.description}</span>
              </div>
              {cat.evidence.length > 0 && (
                <ul className="mt-2 space-y-1 pl-5">
                  {cat.evidence.map((ev) => (
                    <li key={ev.url} className="truncate text-xs">
                      <a
                        href={ev.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-gray-400 underline decoration-dotted hover:text-gray-200"
                        title={`matched pattern: ${ev.pattern}`}
                      >
                        {ev.url}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
