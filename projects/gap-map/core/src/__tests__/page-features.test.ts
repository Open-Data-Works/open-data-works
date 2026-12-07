import { describe, expect, it } from "vitest";
import { isHomepageEcho } from "../page-features.js";

/**
 * Oswego NY (2026-11-30): /budget answers 200 with the homepage; only its editor scripts differ,
 * and the homepage carries a floating "Parking Ban" alert the echo does not (similarity 0.97).
 */
const NEWS = Array.from(
  { length: 40 },
  (_, i) => `<p>News item ${i}: the council met on road ${i * 7} and park ${i * 3} matters.</p>`,
).join("");
const oswego = (script: string, alert = "") => `<html><head><title>City of Oswego, NY</title>
  <script>${script}</script></head><body>
  <nav><a href="/government">Government</a></nav>
  <h1>Welcome to the City of Oswego</h1>${alert}
  <h2>Recent News</h2>${NEWS}
  <p>Downtown dining: lunch specials and budget options along the river.</p>
  <footer>13 W Oneida St</footer></body></html>`;
const HOME = {
  url: "https://www.oswegony.gov/",
  finalUrl: "https://www.oswegony.gov/",
  body: oswego(
    "RZ.module='generic';",
    "<p>** The City of Oswego Parking Ban is NOT currently in effect **</p>",
  ),
};

describe("isHomepageEcho", () => {
  it("knows the homepage served again under another address (Oswego NY's /budget)", () => {
    const budget = {
      url: "https://www.oswegony.gov/budget",
      finalUrl: "https://www.oswegony.gov/budget",
      body: oswego("RZ.module='revize_topnav';"),
    };
    expect(isHomepageEcho(budget, HOME)).toBe(true);
    // Without headings to compare, only the very same text is the homepage.
    const bare = (b: string) => b.replace(/<h[12]>[^<]*<\/h[12]>/g, "");
    expect(
      isHomepageEcho({ ...budget, body: bare(budget.body) }, { ...HOME, body: bare(HOME.body) }),
    ).toBe(false);
    expect(
      isHomepageEcho({ ...budget, body: bare(HOME.body) }, { ...HOME, body: bare(HOME.body) }),
    ).toBe(true);
  });

  it("knows a redirect to the homepage, whatever it served", () => {
    for (const finalUrl of [
      "https://oswegony.gov/",
      "https://www.oswegony.gov",
      "https://www.oswegony.gov/index.php",
    ])
      expect(
        isHomepageEcho(
          { url: "https://www.oswegony.gov/finance", finalUrl, body: "<p>x</p>" },
          HOME,
        ),
        finalUrl,
      ).toBe(true);
  });

  it("knows a script shell served on every path: the same bytes, no text to compare", () => {
    const shell = `<title>City of X</title><div id="root"></div><script src="/app.js"></script>`;
    const home = { url: "https://x.gov/", finalUrl: "https://x.gov/", body: shell };
    expect(
      isHomepageEcho(
        { ...home, url: "https://x.gov/budget", finalUrl: "https://x.gov/budget" },
        home,
      ),
    ).toBe(true);
  });

  it("is not the homepage itself, a real page, or an empty answer", () => {
    expect(isHomepageEcho({ ...HOME, body: oswego("other") }, HOME)).toBe(false);
    expect(
      isHomepageEcho(
        {
          url: "https://www.oswegony.gov/index.php",
          finalUrl: "https://www.oswegony.gov/index.php",
          body: HOME.body,
        },
        HOME,
      ),
    ).toBe(false);
    const real = oswego("").replace("Welcome to the City of Oswego", "Budget 2026");
    expect(
      isHomepageEcho(
        {
          url: "https://www.oswegony.gov/budget",
          finalUrl: "https://www.oswegony.gov/budget",
          body: real,
        },
        HOME,
      ),
    ).toBe(false);
    // The same title on every page of the site is not enough: a real page has its own content.
    const other = `<title>City of Oswego, NY</title><h1>Welcome to the City of Oswego</h1><h2>Recent News</h2><p>Adopted budget, FY2026.</p>`;
    expect(
      isHomepageEcho(
        {
          url: "https://www.oswegony.gov/budget",
          finalUrl: "https://www.oswegony.gov/budget",
          body: other,
        },
        HOME,
      ),
    ).toBe(false);
    expect(
      isHomepageEcho(
        {
          url: "https://www.oswegony.gov/budget",
          finalUrl: "https://www.oswegony.gov/budget",
          body: "",
        },
        { ...HOME, body: "" },
      ),
    ).toBe(false);
    expect(isHomepageEcho({ url: "not a url", finalUrl: "not a url", body: HOME.body }, HOME)).toBe(
      false,
    );
  });
});
