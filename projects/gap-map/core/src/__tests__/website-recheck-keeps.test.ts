import { describe, it, expect } from "vitest";
import {
  assessHomepage,
  placeSiblingFor,
  siblingMismatch,
  type GovernmentIdentity,
} from "../website-assess.js";

// Real official sites the 90-day re-check would have withdrawn (2026-12-22 replay of 4,620 stored
// pages), as made-up places, each beside the wrong page the same rule must still turn down.
const gov = (name: string, gov_type: string, state: string): GovernmentIdentity => ({
  name,
  gov_type,
  state,
});
const read = (
  g: GovernmentIdentity,
  finalUrl: string,
  title: string,
  body: string,
): ReturnType<typeof assessHomepage> =>
  assessHomepage(g, {
    status: 200,
    finalUrl,
    contentType: "text/html",
    body: `<html><head><title>${title}</title></head><body>${body}</body></html>`,
  });
const NAV = "<nav>Agendas Minutes Clerk Assessor Zoning</nav>";

const TWO_PICTURES = `<title>Portal Page | Oakmere, WI</title>
    <a href="/1"><img src="t.png" alt="Town of Oakmere, WI homepage"></a>
    <a href="/2"><img src="v.png" alt="Village of Oakmere, WI homepage"></a>`;

describe("one site for two governments", () => {
  const town = gov("TOWN OF OAKMERE", "township", "NY");
  it("reads a joint title in either order as this government's", () => {
    for (const title of ["Town and Village of Oakmere", "Village and Town of Oakmere"])
      expect(read(town, "https://oakmereny.gov/", title, NAV).verdict, title).toBe("accepted");
    const twp = gov("TOWNSHIP OF OAKMERE", "township", "MI");
    const a = read(twp, "https://oakmeremi.gov/", "Oakmere Village &amp; Township", NAV);
    expect(a.verdict).toBe("accepted");
  });
  it("still turns down the village's own title for the township", () => {
    const twp = gov("TOWNSHIP OF OAKMERE", "township", "MI");
    const a = read(twp, "https://oakmeremi.gov/", "Oakmere Village", NAV);
    expect(a.reasons[0]).toBe("title_names_other_government");
  });

  const city = gov("CITY OF OAKMERE", "municipal", "IN");
  it("keeps the city's own host titled for the county it is shared with", () => {
    const shared = `${NAV}<p>Website for the City of Oakmere and Thornbury County.</p>`;
    const title = "Portal | Thornbury County, IN";
    expect(read(city, "https://www.oakmeregov.org/", title, shared).verdict).toBe("accepted");
    // The county's own host, and a page that only mentions both, stay the county's.
    const onCounty = read(city, "https://www.thornburyin.org/", title, shared);
    expect(onCounty.reasons).toContain("title_names_other_government");
    const apart = `${NAV}<p>City of Oakmere: see their site. Thornbury County offices.</p>`;
    expect(read(city, "https://www.oakmeregov.org/", title, apart).reasons[0]).toBe(
      "title_names_other_government",
    );
  });

  it("knows a merged township by its initials", () => {
    const first = gov("TOWNSHIP OF FOXDALE", "township", "IN");
    const url = "https://www.in.gov/townships/fun/";
    const spelled = `<h1>Foxdale Upton Norwick Township</h1>${NAV}`;
    expect(read(first, url, "FUN Township: Home", spelled).verdict).toBe("accepted");
    // Not when the initials stand for others, or for nothing the page spells out.
    const others = `<h1>Fairmere Upton Norwick Township</h1>${NAV}`;
    expect(read(first, url, "FUN Township: Home", others).verdict).not.toBe("accepted");
    expect(read(first, url, "FUN Township: Home", `<p>Foxdale</p>${NAV}`).verdict).not.toBe(
      "accepted",
    );
  });

  const TWO = TWO_PICTURES;
  it("keeps the front page that sends visitors to the town or the village", () => {
    const wi = gov("TOWN OF OAKMERE", "township", "WI");
    const url = "https://www.oakmerewi.gov/1372/Portal-Page";
    expect(placeSiblingFor(wi, TWO, ["VILLAGE OF OAKMERE"], url)).toBeNull();
    // A link to the town's site on the village's page is not a portal.
    const one = TWO.replace(/<a href="\/2">.*<\/a>/, "");
    expect(placeSiblingFor(wi, one, ["VILLAGE OF OAKMERE"], url)).toBe("VILLAGE OF OAKMERE");
    // Nor is the town's own logo the township's picture, though a township is called a town too.
    const twp = gov("TOWNSHIP OF OAKMERE", "township", "SD");
    const logo = `<title>Oakmere, SD</title><img src="l.png" alt="Town of Oakmere Logo">`;
    expect(placeSiblingFor(twp, logo, ["TOWN OF OAKMERE"], "https://oakmeresd.org/")).toBe(
      "TOWN OF OAKMERE",
    );
  });
});

describe("the name in another spelling", () => {
  it("reads a title spaced differently from the Census name", () => {
    const g = gov("TOWN OF SAN MA RINO", "municipal", "LA");
    const body = "<nav>Government Visitors Museum Fishing</nav>";
    const own = read(g, "https://townofsanmarino.org/", "Town of San Marino | Bayou", body);
    expect(own.verdict).toBe("accepted");
  });
  it("reads one vowel off only beside the state and the type word", () => {
    const g = gov("TOWN OF MASSAWATTAMIE PARK", "municipal", "IN");
    const url = "https://www.townofmassawattomieparkin.org/";
    const body = "<nav>Resident Info Police Administration Clerk</nav>";
    const own = read(g, url, "Town of Massawattomie Park, Indiana", body);
    expect(own.verdict).toBe("accepted");
    for (const title of [
      "Town of Massawattomie Park", // no state
      "Town of Massawattomie Park, Iowa", // another state
      "Town of Massawattenie Park, Indiana", // more than a vowel
      "City of Massawattomie Park, Indiana", // another kind
    ])
      expect(read(g, url, title, body).verdict, title).not.toBe("accepted");
  });
  it("reads a title cut off mid-name on the government's own host", () => {
    const g = gov("TOWN OF NETHERCUMBERLAND", "township", "NY");
    const body = `${NAV}<p>Welcome to the Town of Nethercumberland</p>`;
    const url = "https://www.nethercumberlandny.gov/";
    expect(read(g, url, "Home | Town Of Nethercumberla", body).verdict).toBe("accepted");
    const other = read(g, url, "Home | Town Of Netherfield", body);
    expect(other.reasons[0]).toBe("title_names_other_government");
  });
  it("reads a last number word as its numeral", () => {
    const g = gov("VILLAGE OF OAKMERE SECTION THREE", "municipal", "MD");
    const title = "Oakmere Village Section 3, MD | Official Website";
    const at = (n: number) =>
      read(g, `https://www.oakmeresection${n}.org/`, title.replace("3", `${n}`), NAV).verdict;
    expect(at(3)).toBe("accepted");
    expect(at(5)).not.toBe("accepted");
  });
});

describe("the government's own title and menu", () => {
  it("does not read where a village lies as the county's title", () => {
    const g = gov("VILLAGE OF THORNBURY", "municipal", "NE");
    const sentence =
      "Thornbury, Nebraska is a community of 600 people in the northwest corner of Thornbury County.";
    const siblings = ["COUNTY OF THORNBURY"];
    expect(siblingMismatch(`Thornbury | ${sentence}`, g, siblings)).toBeNull();
    for (const title of ["Thornbury County, Nebraska", "Thornbury | Thornbury County", sentence])
      expect(siblingMismatch(title, g, siblings), title).toBe("COUNTY OF THORNBURY");
  });
  it("counts public meetings and boards as a government's menu, not one of them alone", () => {
    const g = gov("TOWN OF OAKMERETON", "municipal", "NC");
    const at = (menu: string) =>
      read(g, "https://www.oakmereton.net/", "Welcome - Oakmereton, NC", `<nav>${menu}</nav>`)
        .verdict;
    expect(at("Departments Public Meetings Boards &amp; Commissions")).toBe("accepted");
    expect(at("Events Lodging Public Meetings")).toBe("inconclusive");
  });
});

// Wrong pages the first version of these rules let in (independent review, 2026-12-22).
describe("the wrong pages beside them stay out", () => {
  it("does not take a short name one vowel off: it is another place", () => {
    const g = gov("TOWNSHIP OF OSMIRA", "township", "MI");
    const a = read(g, "https://asmiratownship.org/", "Asmira Township, Michigan", NAV);
    expect(a.reasons).toContain("title_names_other_government");
    expect(a.verdict).not.toBe("accepted");
  });
  it("does not take a newspaper or a league for its menu", () => {
    const g = gov("CITY OF OAKMERETON", "municipal", "OH");
    const menu =
      "<nav>Government Sports Departments Public Notices Public Meetings Boards and Commissions</nav>";
    for (const [host, title] of [
      ["oakmeretonobserver.com", "Oakmereton Observer"],
      ["oakmeretonleague.org", "Oakmereton Citizens League"],
      ["oakmeretontownhomes.com", "Oakmereton Townhomes Association"],
      ["oakmereton.org", "Oakmereton Community Association"],
      ["oakmereton.com", "Oakmereton News"],
    ] as const) {
      const less = menu
        .replace("Government Sports Departments ", "Government ")
        .replace(" Public Notices", "");
      expect(read(g, `https://${host}/`, title, less).verdict, title).not.toBe("accepted");
    }
  });
  it("does not take a club or service of both governments", () => {
    const town = gov("TOWN OF OAKMERE", "township", "NY");
    for (const title of [
      "Town and Village of Oakmere Historical Society",
      "Historical Society of the Town and Village of Oakmere",
      "Oakmere Village and Town Library",
      "Oakmere Historical Society | Town and Village of Oakmere",
      "Thornbury Library | Town and Village of Oakmere, NY",
    ])
      expect(
        read(town, "https://oakmerehistory.org/", title, "<p>History Museum New York</p>").verdict,
        title,
      ).not.toBe("accepted");
  });
  it("does not take the county's own office for the city", () => {
    const city = gov("CITY OF OAKMERE", "municipal", "IN");
    const body = `${NAV}<p>Serving the City of Oakmere and Thornbury County, Indiana.</p>`;
    for (const office of ["Area Plan Commission", "Health Department", "Farm Bureau"])
      expect(
        read(city, "https://www.oakmereplan.org/", `Thornbury County ${office}`, body).verdict,
        office,
      ).not.toBe("accepted");
  });
  it("does not take the village's own site for a portal because it links the town", () => {
    const wi = gov("TOWN OF OAKMERE", "township", "WI");
    const at = (html: string) =>
      placeSiblingFor(wi, html, ["VILLAGE OF OAKMERE"], "https://www.oakmerewi.gov/");
    const logos = `<title>Oakmere, WI</title><a href="/"><img alt="Village of Oakmere Logo"></a>
      <a href="https://town.example/"><img alt="Town of Oakmere logo"></a>`;
    expect(at(`${logos}<p>${"Village Board news and minutes. ".repeat(60)}</p>`)).toBe(
      "VILLAGE OF OAKMERE",
    );
    expect(at(`${logos}<nav>Village Board Agendas Minutes Clerk</nav>`)).toBe("VILLAGE OF OAKMERE");
    expect(at(TWO_PICTURES.replace(/<\/?a[^>]*>/g, ""))).toBe("VILLAGE OF OAKMERE");
    expect(at(TWO_PICTURES)).toBeNull();
  });
});
