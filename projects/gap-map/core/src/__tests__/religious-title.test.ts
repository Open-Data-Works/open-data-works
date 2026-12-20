// A church's or ministry's site named like the government (2026-12-20: unityvillagechapel.org was
// promoted as Unity Village MO's website), and the governments whose own names hold those words.
import { describe, it, expect } from "vitest";
import {
  assessHomepage,
  RELIGIOUS_TITLE,
  type FetchedPage,
  type GovernmentIdentity,
} from "../website-assess.js";
import { acceptOnSource } from "../website-verify.js";

const NAV = `<nav><a>Agendas &amp; Minutes</a><a>Town Council</a><a>Mayor</a><a>Town Clerk</a>
  <a>Departments</a><a>Zoning</a></nav>`;

function page(title: string, finalUrl: string, body = NAV): FetchedPage {
  return {
    status: 200,
    finalUrl,
    contentType: "text/html",
    body: `<html><head><title>${title}</title></head><body>${body}<p>Welcome.</p></body></html>`,
  };
}

const gov = (name: string, state: string, gov_type = "municipal"): GovernmentIdentity => ({
  name,
  state,
  gov_type,
});

describe("religious titles", () => {
  const unity = gov("VILLAGE OF UNITY VILLAGE", "MO");
  const chapel = page(
    "Unity Village Chapel | A Spiritual CommUnity in Lee's Summit",
    "https://www.unityvillagechapel.org/",
    "<nav><a>Visit</a><a>Sunday Service</a><a>Give</a></nav><p>Board of directors.</p>",
  );

  it("does not accept a chapel named like the village, from any source", () => {
    const a = assessHomepage(unity, chapel);
    expect(a.verdict).toBe("inconclusive");
    expect(a.reasons[0]).toBe("non_government_title");
    expect(a.reasons).toContain(RELIGIOUS_TITLE);
    for (const source of ["wikidata", "directory", "ai", "census"]) {
      expect(acceptOnSource(source, a).verdict, source).toBe("inconclusive");
    }
  });

  it("covers ministries, congregations and churches", () => {
    for (const title of [
      "Unity Village Ministries",
      "Unity Village Congregation",
      "Unity Village Community Church",
      "Spiritual Life at Unity Village",
    ]) {
      const a = assessHomepage(unity, page(title, "https://www.example.org/"));
      expect(a.reasons, title).toContain(RELIGIOUS_TITLE);
      expect(a.verdict, title).not.toBe("accepted");
    }
  });

  it("keeps governments whose own name holds the word", () => {
    for (const [g, title, url] of [
      [gov("TOWN OF CHAPEL HILL", "NC"), "Town of Chapel Hill", "https://www.townofchapelhill.org/"],
      [gov("TOWN OF CHAPEL HILL", "NC"), "Chapel Hill, NC", "https://www.chapelhillnc.gov/"],
      [gov("TOWN OF CHURCH POINT", "LA"), "Church Point, Louisiana", "https://churchpointla.gov/"],
      [gov("TOWN OF CHURCH HILL", "TN"), "Church Hill, TN | Official Website", "https://churchhilltn.gov/"],
      [gov("CITY OF FALLS CHURCH", "VA"), "Falls Church, VA", "https://www.fallschurchva.gov/"],
    ] as const) {
      const a = assessHomepage(g, page(title, url));
      expect(a.reasons, title).not.toContain(RELIGIOUS_TITLE);
      expect(a.verdict, title).toBe("accepted");
    }
  }); // prettier-ignore

  it("still reads a library, school or church named like the town as theirs", () => {
    const g = gov("TOWN OF CHURCH POINT", "LA");
    for (const title of ["Church Point Library", "Church Point High School", "First Baptist Church of Church Point"]) {
      expect(assessHomepage(g, page(title, "https://www.example.org/")).reasons[0], title).toBe(
        "non_government_title",
      );
    }
  }); // prettier-ignore

  it("keeps a government's self-titled page that mentions a chapel, and never reads parish", () => {
    const own = assessHomepage(
      unity,
      page("Village of Unity Village - Chapel Events", "https://www.unityvillagemo.gov/"),
    );
    expect(own.reasons).not.toContain(RELIGIOUS_TITLE);
    expect(own.verdict).toBe("accepted");
    const parish = assessHomepage(
      gov("PARISH OF ST BERNARD", "LA", "county"),
      page("St. Bernard Parish Government", "https://www.sbpg.net/"),
    );
    expect(parish.reasons).not.toContain(RELIGIOUS_TITLE);
    expect(parish.verdict).toBe("accepted");
  });
});
