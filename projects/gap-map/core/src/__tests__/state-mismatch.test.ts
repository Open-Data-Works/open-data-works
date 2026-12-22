// A website that belongs to a same-named government in ANOTHER state: Chippewa Township MI was
// stored with chippewatwp.com ("Chippewa Township, OH"), DeKalb TX with DeKalb IL's site. The
// 2026-12-22 sweep found the same address listed for two governments of different states dozens
// of times. The page says which state it is in; nothing read it. Synthetic pages.
import { describe, it, expect } from "vitest";
import { stateMismatch } from "../website-assess.js";
import {
  STATE_MISMATCH,
  acceptOnSource,
  applyCountyGuard,
  withdrawsWebsite,
  type CheckResult,
  type GovernmentRow,
} from "../website-verify.js";
import { migratedD1, seedGovernments } from "./sqlite-d1.js";

const page = (title: string, body: string) =>
  `<html><head><title>${title}</title></head><body>${body}</body></html>`;
const CHIPPEWA = { name: "TOWNSHIP OF CHIPPEWA", gov_type: "township", state: "MI" };
const DEKALB = { name: "CITY OF DEKALB", gov_type: "municipal", state: "TX" };

describe("stateMismatch: the title puts the name in another state", () => {
  it("reads 'Name, ST' and 'Name, State'", () => {
    expect(stateMismatch(page("Chippewa Township, OH", "Trustees meet"), CHIPPEWA)).toBe("OH");
    expect(stateMismatch(page("DeKalb, IL | Official Website", "Agendas"), DEKALB)).toBe("IL");
    expect(stateMismatch(page("City of DeKalb, Illinois", "Agendas"), DEKALB)).toBe("IL");
    expect(stateMismatch(page("Home | Town of DeKalb - Illinois", "x"), DEKALB)).toBeNull();
  });
  it("holds even when the page mentions our state in passing", () => {
    const html = page("DeKalb, IL | Official Website", "Our sister city is in Texas.");
    expect(stateMismatch(html, DEKALB)).toBe("IL");
  });
  it("is silent when the title also names our state", () => {
    const delmar = { name: "TOWN OF DELMAR", gov_type: "municipal", state: "DE" };
    expect(stateMismatch(page("Delmar, MD and Delmar, DE", ""), delmar)).toBeNull();
    expect(stateMismatch(page("Delmar, Maryland and Delaware", ""), delmar)).toBeNull();
  });
  it("does not take a county named after a state for the state", () => {
    const g = (name: string, state: string) => ({ name, gov_type: "township", state });
    const t = (title: string) => page(title, "Supervisors");
    expect(stateMismatch(t("Lemon Township, Wyoming County"), g("TOWNSHIP OF LEMON", "PA"))).toBe(
      null,
    );
    expect(stateMismatch(t("Oxford, Delaware Co."), g("TOWNSHIP OF OXFORD", "OH"))).toBeNull();
    expect(stateMismatch(t("Clinton, Indiana Borough"), g("TOWNSHIP OF CLINTON", "PA"))).toBeNull();
  });
  it("needs our own name before the state, and a capital state code", () => {
    expect(stateMismatch(page("Agendas, IL", "x"), DEKALB)).toBeNull();
    expect(stateMismatch(page("Dekalb, in the heart of it", "x"), DEKALB)).toBeNull();
    const wash = { name: "COUNTY OF WASHINGTON", gov_type: "county", state: "PA" };
    expect(stateMismatch(page("WASHINGTON, CO. OFFICES", "x"), wash)).toBeNull();
    expect(stateMismatch(page("DEKALB, OR HOW WE GREW", "x"), DEKALB)).toBeNull();
  });
});

describe("stateMismatch: the government's own address is in another state", () => {
  it("reads an address in another state when the page never names ours", () => {
    const html = page(
      "Chippewa Township",
      "Chippewa Township Hall 14228 Main Rd, Chippewa, PA 15401",
    );
    expect(stateMismatch(html, CHIPPEWA)).toBe("PA");
    const spelled = page("Home", "Chippewa Township, Chippewa, Pennsylvania&nbsp;15401-0001");
    expect(stateMismatch(spelled, CHIPPEWA)).toBe("PA");
  });
  it("is silent when the page names our state anywhere, in words, by code, ZIP or address", () => {
    const with_ = (s: string) =>
      page("Home", `Chippewa Township, 14228 Main Rd, Chippewa, PA 15401. ${s}`);
    for (const own of [
      "State of Michigan",
      "Barbeau, MI",
      "MI 49710",
      "Barbeau 49710",
      "Barbeau, Mi",
      "barbeau, mi",
      "Barbeau, Mich.",
    ])
      expect(stateMismatch(with_(own), CHIPPEWA), own).toBeNull();
    const host = "https://chippewatownshipmi.org/";
    expect(stateMismatch(with_(""), CHIPPEWA, host)).toBeNull();
    expect(stateMismatch(with_(""), CHIPPEWA, "https://chippewa.mi.us/")).toBeNull();
    expect(stateMismatch(with_(""), CHIPPEWA, "https://chippewamitownship.org/")).toBeNull();
    expect(stateMismatch(with_(""), CHIPPEWA, "https://www.chippewa.gov/")).toBeNull();
    expect(stateMismatch(with_(""), CHIPPEWA, "https://chippewatwp.com/")).toBe("PA");
  });
  it("ignores a vendor's, a payment box's, a lawmaker's and a border post office's address", () => {
    for (const other of [
      "Chippewa Township | Official Website. Website by Acme, Troy, PA 15401",
      "Chippewa Township: pay taxes to PO Box 1, Lodi, PA 15401",
      "Make checks payable to Chippewa Township, PO Box 1, Lodi, PA 15401",
      "Chippewa Township. Write to Congress, Washington, DC 20515",
      "Chippewa Township, PO Box 4, Toledo, OH 43604",
      "Mail water bills to: Chippewa Township, PO Box 4, Chippewa, PA 15401",
      "© 2025 Chippewa Township | Acme LLC, 150 Oak Blvd, Chippewa, PA 15401",
      "© 2025 Chippewa Township. Created by Acme, Boise, ID 83702",
      "Chippewa Township Code of Ordinances, Codebook, Tallahassee, FL 32316",
      "Chippewa Township. 1 Main St, Chippewa, OH 44230",
      `Chippewa Township. ${"Trustees meet monthly. ".repeat(8)} Lodi, PA 15401`,
    ])
      expect(stateMismatch(page("Chippewa Township", other), CHIPPEWA), other).toBeNull();
  });
  it("ignores a code whose ZIP is not that state's", () => {
    expect(
      stateMismatch(page("Chippewa Township", "Form ID 12345, PO 44230"), CHIPPEWA),
    ).toBeNull();
    expect(stateMismatch(page("Home", "Chippewa Township OH 90210"), CHIPPEWA)).toBeNull();
  });
  it("is silent for a page with no address, and for an unknown state", () => {
    expect(stateMismatch(page("Chippewa Township", "Trustees meet monthly"), CHIPPEWA)).toBeNull();
    const pr = { ...CHIPPEWA, state: "PR" };
    expect(stateMismatch(page("Chippewa", "Doylestown, OH 44230"), pr)).toBeNull();
  });
  it("does not vouch by script text", () => {
    const html = page(
      "Home",
      "<script>var s='Michigan'</script>Chippewa Township, Chippewa, PA 15401",
    );
    expect(stateMismatch(html, CHIPPEWA)).toBe("PA");
  });
});

describe("a state mismatch in the job", () => {
  const row: GovernmentRow = {
    ...DEKALB,
    id: "191597",
    county_name: "BOWIE",
    website_candidate_id: null,
  };
  const result = (source: string, body: string, reasons: string[]): CheckResult => ({
    via: "worker",
    candidate: {
      id: 1,
      government_id: row.id,
      url: "http://www.cityofdekalb.com/",
      source,
      evidence_r2_key: null,
      final_url: null,
      reasons: null,
      source_ref: null,
    },
    page: {
      status: 200,
      finalUrl: "https://www.cityofdekalb.com/",
      contentType: "text/html",
      body,
    },
    assessment: { verdict: "accepted", score: 0.9, reasons, title: "DeKalb, IL" },
    evidenceKey: null,
  });
  const il = page("DeKalb, IL | Official Website", "164 E. Lincoln Hwy, DeKalb, IL 60115");
  const setup = async () => {
    const { db, sqlite } = await migratedD1();
    seedGovernments(sqlite, [{ id: row.id, name: row.name, state: "TX", county: "BOWIE" }]);
    return db;
  };

  it("turns an acceptance down whatever its source, and withdraws the website", async () => {
    const db = await setup();
    for (const [source, own] of [
      ["census", "title_name"],
      ["directory", "directory_listed"],
      ["ai", "research_confirmed"],
    ] as const) {
      const [r] = await applyCountyGuard(
        db,
        [result(source, il, [own, "civic_words"])],
        new Map([[row.id, row]]),
      );
      expect(r!.assessment.verdict, source).toBe("inconclusive");
      expect(r!.assessment.reasons[0], source).toBe(`${STATE_MISMATCH}il`);
      expect(r!.assessment.reasons, source).not.toContain("directory_listed");
      expect(r!.assessment.reasons, source).not.toContain("research_confirmed");
      expect(withdrawsWebsite(r!.assessment), source).toBe(true);
      expect(acceptOnSource("ai", r!.assessment).verdict, source).toBe("inconclusive");
    }
  });
  it("leaves the town's own page and a wall accepted on its source's word", async () => {
    const db = await setup();
    const own = page("City of DeKalb, Texas", "DeKalb, TX 75559");
    const out = await applyCountyGuard(
      db,
      [
        result("census", own, ["title_phrase"]),
        result("directory", il, ["directory_listed", "blocked:http_403"]),
      ],
      new Map([[row.id, row]]),
    );
    expect(out.map((r) => r.assessment.verdict)).toEqual(["accepted", "accepted"]);
  });
});
