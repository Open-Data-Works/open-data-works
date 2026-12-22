import { describe, it, expect } from "vitest";
import { assessHomepage, type FetchedPage, type GovernmentIdentity } from "../website-assess.js";

const NAV = `<nav><a>Agendas &amp; Minutes</a><a>City Council</a><a>Mayor</a><a>City Clerk</a>
  <a>Departments</a><a>Zoning</a></nav>`;
const html = (titles: string[], text = "", nav = NAV) =>
  `<html><head><title>${titles[0] ?? ""}</title>${titles
    .slice(1)
    .map((t) => `<meta property="og:title" content="${t}">`)
    .join("")}</head><body>${nav}<p>${text}</p></body></html>`;
const at = (finalUrl: string, body: string, over: Partial<FetchedPage> = {}): FetchedPage => ({
  status: 200,
  finalUrl,
  contentType: "text/html",
  body,
  ...over,
});
const gov = (name: string, gov_type: string, state: string): GovernmentIdentity => ({
  name,
  gov_type,
  state,
});

const MITCHELL = gov("COUNTY OF MITCHELL", "county", "KS");
const DE_GRAFF = gov("VILLAGE OF DE GRAFF", "municipal", "OH");
const IDA = gov("TOWNSHIP OF IDA", "township", "MI");
const INDIANA = gov("COUNTY OF INDIANA", "county", "PA");
const CHISHOLM = gov("CITY OF CHISHOLM", "municipal", "MN");
const BRIGHAM = gov("CITY OF BRIGHAM CITY", "municipal", "UT");

describe("a title that opens with the government's own name and goes on in a sentence", () => {
  it("is not the organisation the sentence mentions", () => {
    const county = html(
      [
        "Mitchell County Kansas - Mitchell County Kansas, located in the Solomon Valley along Highway 24 in North Central Kansas, is also home of Beloit and Solomon Valley Economic Development",
      ],
      "Mitchell County, Kansas",
    );
    expect(
      assessHomepage(MITCHELL, at("https://www.mitchellcountykansas.com/", county)),
    ).toMatchObject({ verdict: "accepted" });
    const village = html(
      [
        "Village of DeGraff, Ohio – The Village of DeGraff is located in Logan County and is the home of the Riverside Local School District.",
      ],
      "De Graff, Ohio",
    );
    expect(assessHomepage(DE_GRAFF, at("https://degraffoh.com/", village)).verdict).toBe(
      "accepted",
    );
  });
  it.each([
    // The organisation is the title's own subject.
    ["Mitchell County Economic Development", "https://www.mitchellcountykansas.com/"],
    ["Mitchell County | Economic Development", "https://www.mitchellcountykansas.com/"],
    [
      "Mitchell County Kansas Economic Development - Mitchell County Kansas is a great place to live, work and raise a family near the lake",
      "https://www.mitchellcountykansas.com/",
    ],
    // Another body's host.
    [
      "Mitchell County - Mitchell County Kansas is located in the Solomon Valley and is served by the Solomon Valley Economic Development office",
      "https://www.svedc.com/",
    ],
  ])("still holds back %s", (title, url) => {
    const a = assessHomepage(MITCHELL, at(url, html([title], "Mitchell County, Kansas")));
    expect(a.verdict).toBe("inconclusive");
    expect(a.reasons[0]).toBe("non_government_title");
  });
  it.each([
    [
      "mitchellcountyedc.com",
      "Mitchell County - The Mitchell County Economic Development Corporation helps businesses start, grow and relocate to Beloit and the valley",
    ],
    [
      "visitmitchellcounty.com",
      "Mitchell County - The Mitchell County Tourism Bureau invites you to explore Beloit, Waconda Lake and the beautiful Solomon Valley",
    ],
    [
      "mitchellcountyida.com",
      "Mitchell County | Economic development, available sites and buildings, workforce data and incentives for companies looking at north central Kansas",
    ],
  ])("still holds back an organisation whose host adds to the name (%s)", (host, title) => {
    const a = assessHomepage(MITCHELL, at(`https://${host}/`, html([title], "Mitchell County")));
    expect(a.reasons[0]).toBe("non_government_title");
    expect(a.verdict).toBe("inconclusive");
  });
  it("still holds back an organisation that says in its sentence who it is", () => {
    const ROOKS = gov("COUNTY OF ROOKS", "county", "KS");
    for (const [host, title] of [
      [
        "rookscounty.com",
        "Rooks County, Kansas | The Rooks County Economic Development Authority helps new and growing businesses find sites, grants and workers",
      ],
      [
        "rookscountykansas.com",
        "Rooks County - Your visitors bureau guide to hotels, dining, hunting, fishing, events and trails across the county",
      ],
    ] as const) {
      const a = assessHomepage(
        ROOKS,
        at(`https://${host}/`, html([title], "Rooks County, Kansas")),
      );
      expect(a.verdict, host).toBe("inconclusive");
    }
  });
  it("does not join the words around the name into another name", () => {
    const GRETNA = gov("CITY OF GRETNA", "municipality", "NE");
    const body = html(
      ["Economic Development - City of Gretna - Council"],
      "City of Gretna, Nebraska",
    );
    expect(assessHomepage(GRETNA, at("https://www.gretnane.org/", body)).verdict).toBe("accepted");
  });
  it("needs the government's business on the page", () => {
    const t =
      "Mitchell County - The Mitchell County Economic Development Corporation helps businesses start, grow and relocate to Beloit and the valley";
    const a = assessHomepage(
      MITCHELL,
      at("https://mitchellcounty.com/", html([t], "Mitchell County", "")),
    );
    expect(a.verdict).toBe("inconclusive");
  });
  it("drops the same sentence sent again as a title of its own", () => {
    const line =
      "Mitchell County Kansas, located in the Solomon Valley along Highway 24, is also home of Beloit and Solomon Valley Economic Development";
    const body = html(
      [`Mitchell County Kansas - ${line}`, "Mitchell County Kansas", line],
      "Mitchell County",
    );
    expect(
      assessHomepage(MITCHELL, at("https://www.mitchellcountykansas.com/", body)).verdict,
    ).toBe("accepted");
  });
  it("does not vouch for a chamber of commerce", () => {
    const t =
      "Mitchell County - The Mitchell County Chamber of Commerce serves the businesses and the people of Beloit, Cawker City and the whole valley";
    const a = assessHomepage(
      MITCHELL,
      at("https://mitchellcounty.com/", html([t], "Mitchell County")),
    );
    expect(a.verdict).toBe("rejected");
  });
});

describe("a government whose name is an organisation's initials", () => {
  it("reads Ida Township as the township, not a development authority", () => {
    const body = html(["Ida Township &#8211; (Monroe, MI)"], "Ida Township");
    expect(assessHomepage(IDA, at("https://idatownshipmi.gov/", body)).verdict).toBe("accepted");
  });
  it("still holds back its development authority", () => {
    const body = html(["Ida Township Downtown Development Authority"], "Ida Township");
    const twice = html(["Ida Township", "Ida Township"], "Ida Township");
    expect(assessHomepage(IDA, at("https://idatownshipmi.gov/", twice)).verdict).toBe("accepted");
    const initials = html(["Ida Township IDA"], "Ida Township");
    expect(assessHomepage(IDA, at("https://idatownshipida.org/", initials)).verdict).toBe(
      "inconclusive",
    );
    expect(assessHomepage(IDA, at("https://idatownshipdda.org/", body)).verdict).toBe(
      "inconclusive",
    );
  });
});

describe("visitor words on a government's own domain", () => {
  const visit = html(["Visit Indiana County - Indiana County Pennsylvania"], "Indiana County");
  it("accepts a county's own .gov that greets visitors", () => {
    expect(assessHomepage(INDIANA, at("https://www.indianacountypa.gov/", visit)).verdict).toBe(
      "accepted",
    );
  });
  it("does not accept the same title anywhere else", () => {
    for (const url of [
      "https://www.indianacountypa.org/",
      "https://visitindianacountypa.gov/",
      "https://www.indianacountypatourism.gov/",
    ])
      expect(assessHomepage(INDIANA, at(url, visit)).verdict, url).toBe("inconclusive");
    // Nor on the county's domain when nothing on the page is the county's business.
    const bare = html(["Visit Indiana County"], "Indiana County: trails and trees", "");
    expect(assessHomepage(INDIANA, at("https://indianacountypa.gov/", bare)).verdict).toBe(
      "inconclusive",
    );
  });
  it("reads the menu heading Residents & Visitors as a government's", () => {
    const body = html(["Chisholm, MN", "Residents &amp; Visitors"], "City of Chisholm");
    expect(assessHomepage(CHISHOLM, at("https://www.ci.chisholm.mn.us/", body)).verdict).toBe(
      "accepted",
    );
    const bureau = html(["Chisholm, MN", "Visitors Bureau"], "City of Chisholm");
    expect(assessHomepage(CHISHOLM, at("https://www.ci.chisholm.mn.us/", bureau)).verdict).toBe(
      "inconclusive",
    );
  });
});

describe("a title behind more inline styles than the first cut of the page holds", () => {
  const late = (title: string) =>
    `<html><head><style>${"a{color:red}".repeat(30_000)}</style><title>${title}</title></head><body>${NAV}<p>Brigham City</p></body></html>`;
  it("is still read, for and against the page", () => {
    const home = assessHomepage(
      BRIGHAM,
      at("https://www.bcutah.gov/", late("Brigham City | Home")),
    );
    expect(home).toMatchObject({ verdict: "accepted", title: "Brigham City | Home" });
    const visit = at("https://www.visitbrighamcity.com/", late("Visit Brigham City | Lodging"));
    expect(assessHomepage(BRIGHAM, visit).reasons[0]).toBe("non_government_title");
  });
});

describe("an untitled page whose icons have titles", () => {
  it("does not take an icon's title for the page's", () => {
    for (const icon of ["Library", "Visitors", "Parking"]) {
      const body = `<html><head><style>${"a{color:red}".repeat(30_000)}</style></head><body>${NAV}<svg><title>${icon}</title></svg><p>Mitchell County, Kansas. ${"The commissioners meet on Mondays. ".repeat(10)}</p></body></html>`;
      const a = assessHomepage(MITCHELL, at("https://www.mitchellcountykansas.com/", body));
      expect(a, icon).toMatchObject({ verdict: "accepted", title: null });
    }
  });
});

describe("a short name the site writes as one word", () => {
  const LE_RAY = gov("TOWN OF LE RAY", "township", "NY");
  const on = (title: string) =>
    assessHomepage(
      LE_RAY,
      at("https://www.townofleray.gov/", html([title], "Jefferson County, New York")),
    );
  it("is this government's own (Town of LeRay)", () => {
    expect(on("Home | Town of LeRay | Connecting Residents").verdict).toBe("accepted");
  });
  it("is still another government at another level or with another name", () => {
    for (const t of ["Village of LeRay", "Town of LeRoy"])
      expect(on(t).reasons[0], t).toBe("title_names_other_government");
  });
});
