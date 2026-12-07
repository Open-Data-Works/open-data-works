import { useEffect, useRef } from "react";
import * as d3 from "d3";
import * as topojson from "topojson-client";
import type { StateSummary } from "../App.js";

interface Props {
  states: StateSummary[];
  selectedState: string | null;
  onStateSelect: (state: string | null) => void;
}

// US states FIPS → 2-letter abbreviation map (subset; full map loaded from TopoJSON properties)
const FIPS_TO_ABBR: Record<string, string> = {
  "01": "AL",
  "02": "AK",
  "04": "AZ",
  "05": "AR",
  "06": "CA",
  "08": "CO",
  "09": "CT",
  "10": "DE",
  "11": "DC",
  "12": "FL",
  "13": "GA",
  "15": "HI",
  "16": "ID",
  "17": "IL",
  "18": "IN",
  "19": "IA",
  "20": "KS",
  "21": "KY",
  "22": "LA",
  "23": "ME",
  "24": "MD",
  "25": "MA",
  "26": "MI",
  "27": "MN",
  "28": "MS",
  "29": "MO",
  "30": "MT",
  "31": "NE",
  "32": "NV",
  "33": "NH",
  "34": "NJ",
  "35": "NM",
  "36": "NY",
  "37": "NC",
  "38": "ND",
  "39": "OH",
  "40": "OK",
  "41": "OR",
  "42": "PA",
  "44": "RI",
  "45": "SC",
  "46": "SD",
  "47": "TN",
  "48": "TX",
  "49": "UT",
  "50": "VT",
  "51": "VA",
  "53": "WA",
  "54": "WV",
  "55": "WI",
  "56": "WY",
};

const colorScale = d3
  .scaleThreshold<number, string>()
  .domain([10, 25, 40, 55, 70, 85])
  .range(["#7f1d1d", "#b91c1c", "#ea580c", "#ca8a04", "#65a30d", "#16a34a"]);

export default function ChoroplethMap({ states, selectedState, onStateSelect }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const coverageByState = Object.fromEntries(states.map((s) => [s.state, s.coverage_pct]));

  useEffect(() => {
    if (!svgRef.current) return;

    const svg = d3.select(svgRef.current);
    const width = svgRef.current.clientWidth || 960;
    const height = Math.round(width * 0.6);
    svg.attr("viewBox", `0 0 ${width} ${height}`);

    const projection = d3
      .geoAlbersUsa()
      .scale(width * 1.25)
      .translate([width / 2, height / 2]);
    const path = d3.geoPath().projection(projection);

    // Fetch US TopoJSON — standard CDNJS copy
    void d3
      .json<TopoJSON.Topology>("https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json")
      .then((us) => {
        if (!us) return;
        const stateFeatures = topojson.feature(
          us,
          us.objects["states"] as TopoJSON.GeometryCollection,
        );

        svg.selectAll("path.state").remove();

        svg
          .selectAll<SVGPathElement, (typeof stateFeatures.features)[number]>("path.state")
          .data(stateFeatures.features)
          .join("path")
          .attr("class", "state cursor-pointer transition-opacity")
          .attr("d", path as unknown as string)
          .attr("fill", (d) => {
            const fips = String(d.id).padStart(2, "0");
            const abbr = FIPS_TO_ABBR[fips];
            const pct = abbr ? (coverageByState[abbr] ?? 0) : 0;
            return colorScale(pct);
          })
          .attr("stroke", "#1f2937")
          .attr("stroke-width", 0.5)
          .attr("opacity", (d) => {
            if (!selectedState) return 1;
            const fips = String(d.id).padStart(2, "0");
            return FIPS_TO_ABBR[fips] === selectedState ? 1 : 0.4;
          })
          .on("click", function (_, d) {
            const fips = String(d.id).padStart(2, "0");
            const abbr = FIPS_TO_ABBR[fips];
            if (!abbr) return;
            onStateSelect(selectedState === abbr ? null : abbr);
          })
          .append("title")
          .text((d) => {
            const fips = String(d.id).padStart(2, "0");
            const abbr = FIPS_TO_ABBR[fips] ?? "?";
            const pct = coverageByState[abbr] ?? 0;
            return `${abbr}: ${pct.toFixed(1)}% coverage`;
          });
      });
  }, [states, selectedState, onStateSelect, coverageByState]);

  return (
    <div className="rounded-xl bg-gray-900 p-4">
      <svg ref={svgRef} className="w-full" />
      <div className="mt-3 flex items-center justify-center gap-1 text-xs text-gray-400">
        <span>0%</span>
        {["#7f1d1d", "#b91c1c", "#ea580c", "#ca8a04", "#65a30d", "#16a34a"].map((color) => (
          <span key={color} className="h-3 w-8 rounded-sm" style={{ backgroundColor: color }} />
        ))}
        <span>100%</span>
      </div>
    </div>
  );
}
