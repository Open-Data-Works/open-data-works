// Pennsylvania DCED Municipal Statistics, "County / Municipal Contact Person" report: every
// county, city, borough and township with its 6-digit municipal code and website. The report is
// an ASP.NET ReportViewer: display it for all counties and classes, then take its CSV export.
// Only name, county, code and website are read (the report also lists contact people).
import { politeFetcher } from "../lib/polite-request.mjs";

export const sourceUrl =
  "https://apps.dced.pa.gov/munstats-public/ReportInformation2.aspx?report=CountyMuniContact";
const ORIGIN = "https://apps.dced.pa.gov";
const USER_AGENT = "CivicDirectory/1.0 (+https://github.com/Open-Data-Works/open-data-works)";
const { politeFetch } = politeFetcher(USER_AGENT);

export async function fetchPages() {
  const cookies = new Map();
  const call = async (url, init = {}) => {
    const res = await politeFetch(url, {
      ...init,
      headers: {
        Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(init.headers ?? {}),
      },
      timeoutMs: 180_000,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${url} → HTTP ${res.status}`);
    return res.text();
  };
  const form = await call(sourceUrl);
  const hidden = (name) => new RegExp(`name="${name}"[^>]*value="([^"]*)"`).exec(form)?.[1] ?? "";
  const shown = await call(sourceUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      __VIEWSTATE: hidden("__VIEWSTATE"),
      __VIEWSTATEGENERATOR: hidden("__VIEWSTATEGENERATOR"),
      __EVENTVALIDATION: hidden("__EVENTVALIDATION"),
      ctl00$ContentPlaceHolder1$ddCountyId: "NULL",
      ctl00$ContentPlaceHolder1$ddMunicipalityTypeCode: "NULL",
      ctl00$ContentPlaceHolder1$btnDisplay: "Display Report",
    }).toString(),
  });
  const base = /"ExportUrlBase":"([^"]+)"/.exec(shown)?.[1]?.replace(/\\u0026/g, "&");
  if (!base) throw new Error("report did not render (no ExportUrlBase)");
  const url = `${ORIGIN}${base}CSV`;
  return [{ url, body: await call(url) }];
}

/** RFC 4180 rows. */
function csvRows(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') ((field += '"'), i++);
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") (row.push(field), (field = ""));
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      (row.push(field), rows.push(row), (row = []), (field = ""));
    } else field += ch;
  }
  if (field || row.length) (row.push(field), rows.push(row));
  return rows;
}

/** "ABBOTTSTOWN BORO" → "Abbottstown Borough", "X TWP" → "X Township". */
const name = (raw) =>
  raw
    .trim()
    .replace(/ BORO$/i, " Borough")
    .replace(/ TWP$/i, " Township");

export function parse(pages) {
  const out = [];
  for (const p of pages) {
    const [header, ...rows] = csvRows(p.body.replace(/^﻿/, ""));
    const col = (n) => header.indexOf(n);
    const [county, code, muni, site] = [
      col("COUNTY_NAME"),
      col("textbox4"),
      col("MUNICIPALITY_NAME"),
      col("Web_Site"),
    ];
    if ([county, code, muni, site].includes(-1)) throw new Error(`unexpected header: ${header}`);
    for (const r of rows) {
      if (!r[muni]) continue;
      out.push({
        name: name(r[muni]),
        county: r[county],
        website: (r[site] ?? "").trim(),
        ref: r[code],
      });
    }
  }
  return out;
}
