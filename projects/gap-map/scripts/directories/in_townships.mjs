// Indiana townships hosted on the state's own platform: in.gov/townships lists each township
// homepage it hosts as /townships/<name><county number>, the county number being Indiana's
// alphabetical county index (1 Adams … 92 Whitley). One page; the link text is the name.
export const sourceUrl = "https://www.in.gov/townships/";

// Indiana's 92 counties in alphabetical order: index + 1 is the number in the page slug.
const COUNTIES = [
  "Adams",
  "Allen",
  "Bartholomew",
  "Benton",
  "Blackford",
  "Boone",
  "Brown",
  "Carroll",
  "Cass",
  "Clark",
  "Clay",
  "Clinton",
  "Crawford",
  "Daviess",
  "Dearborn",
  "Decatur",
  "DeKalb",
  "Delaware",
  "Dubois",
  "Elkhart",
  "Fayette",
  "Floyd",
  "Fountain",
  "Franklin",
  "Fulton",
  "Gibson",
  "Grant",
  "Greene",
  "Hamilton",
  "Hancock",
  "Harrison",
  "Hendricks",
  "Henry",
  "Howard",
  "Huntington",
  "Jackson",
  "Jasper",
  "Jay",
  "Jefferson",
  "Jennings",
  "Johnson",
  "Knox",
  "Kosciusko",
  "LaGrange",
  "Lake",
  "LaPorte",
  "Lawrence",
  "Madison",
  "Marion",
  "Marshall",
  "Martin",
  "Miami",
  "Monroe",
  "Montgomery",
  "Morgan",
  "Newton",
  "Noble",
  "Ohio",
  "Orange",
  "Owen",
  "Parke",
  "Perry",
  "Pike",
  "Porter",
  "Posey",
  "Pulaski",
  "Putnam",
  "Randolph",
  "Ripley",
  "Rush",
  "St. Joseph",
  "Scott",
  "Shelby",
  "Spencer",
  "Starke",
  "Steuben",
  "Sullivan",
  "Switzerland",
  "Tippecanoe",
  "Tipton",
  "Union",
  "Vanderburgh",
  "Vermillion",
  "Vigo",
  "Wabash",
  "Warren",
  "Warrick",
  "Washington",
  "Wayne",
  "Wells",
  "White",
  "Whitley",
];

export async function fetchPages(get) {
  return [{ url: sourceUrl, body: await get(sourceUrl) }];
}

export function parse(pages) {
  const rows = [];
  const seen = new Set();
  for (const m of pages[0].body.matchAll(
    /<a[^>]*href="\/townships\/([a-z-]+?)(\d+)\/?"[^>]*>([^<]+)<\/a>/g,
  )) {
    const [, , number, name] = m;
    const slug = `${m[1]}${number}`;
    const county = COUNTIES[Number(number) - 1];
    if (!county || seen.has(slug)) continue;
    seen.add(slug);
    rows.push({
      // Link text is sometimes "Union Township 48" or "Jefferson Township 2 Trustee".
      name: name.replace(/\s+(?:\d+|trustee)\b/gi, "").trim(),
      county,
      website: `https://www.in.gov/townships/${slug}/`,
      ref: slug,
    });
  }
  return rows;
}
