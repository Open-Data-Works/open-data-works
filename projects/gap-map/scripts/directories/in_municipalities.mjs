// Accelerate Indiana Municipalities (Aim), member directory: a static JSON file of the state's
// cities and towns with county, class and website.
export const sourceUrl = "https://aimindiana.org/wp-content/uploads/e3_aim_helper/directory.json";

export async function fetchPages(get) {
  return [{ url: sourceUrl, body: await get(sourceUrl) }];
}

const value = (v) => (typeof v === "string" && v !== "null" ? v.trim() : "");

export function parse(pages) {
  return pages.flatMap((p) =>
    JSON.parse(p.body).map((r) => ({
      // Class is "Town", or a city's class ("1st", "2nd", "3rd").
      name: `${value(r.Class) === "Town" ? "Town" : "City"} of ${value(r.Name)}`,
      county: value(r.County),
      website: value(r.Website),
    })),
  );
}
