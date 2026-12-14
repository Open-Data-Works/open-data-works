// Standard search v3 (standard-search-v3.ts; Desk drafts/odw-cheaper-step4-v2): the new step 3
// addresses, the unique-name gate in settle, and the closed routing of step 4 to Haiku.
import { describe, expect, it } from "vitest";
import type { Dossier, DossierFetch, DossierSubject, PageRead } from "../directory-dossier.js";
import { settle, settleAll } from "../standard-search.js";
import {
  ESCALATION_REASONS,
  STEP_FOUR_MODEL,
  escalationReasons,
  routeStepFour,
  uniqueNameIds,
  v3Leads,
} from "../standard-search-v3.js";

const gov = (over: Partial<DossierSubject> = {}): DossierSubject => ({
  id: "1",
  name: "VILLAGE OF EDDYVILLE",
  gov_type: "municipal",
  state: "IL",
  county_name: "POPE",
  population: 100,
  candidates: [],
  ...over,
});
const read = (over: Partial<PageRead> = {}): PageRead => ({
  title: "Village of Eddyville, Illinois",
  namesGovernment: true,
  namesState: true,
  namesCounty: false,
  score: 0.9,
  verdict: "accepted",
  newestMeetingYear: 2026,
  stale: false,
  ...over,
});
const probe = (url: string, r: PageRead): DossierFetch => ({
  url,
  role: "probe",
  why: "likely address",
  outcome: "fetched",
  read: r,
});
const dossier = (subject: DossierSubject, fetches: DossierFetch[]): Dossier => ({
  subject,
  fetches,
  notChecked: [],
  priorSkips: [],
});

describe("v3Leads", () => {
  it("makes a state .gov subdomain, vendor subdomains and a state platform path", () => {
    const urls = v3Leads(gov({ name: "TOWN OF OVID", state: "CO" })).map((l) => l.url);
    expect(urls).toContain("https://ovid.colorado.gov/");
    expect(urls).toContain("https://villageofovid.myruralwater.com/");
    expect(urls).toContain("https://ovid.municipalimpact.com/");
    expect(v3Leads(gov({ name: "TOWN OF CAIRO", state: "WV" })).map((l) => l.url)).toContain(
      "https://local.wv.gov/cairo/",
    );
  });
  it("makes none for a county or a name under three letters", () => {
    expect(v3Leads(gov({ gov_type: "county", name: "ALCORN COUNTY" }))).toEqual([]);
    expect(v3Leads(gov({ name: "TOWN OF OX" }))).toEqual([]);
  });
});

describe("unique-name gate", () => {
  const page = probe("https://eddyvilleil.gov/", read());
  it("settles a guessed page that never names the county only when the name is unique", () => {
    const d = dossier(gov(), [page]);
    expect(settle(d).action).toBe("model");
    expect(settle(d, { uniqueNames: new Set(["1"]) }).action).toBe("website");
    expect(settle(d, { uniqueNames: new Set(["2"]) }).action).toBe("model");
  });
  it("still needs the state on the page", () => {
    const d = dossier(gov(), [probe("https://x.org/", read({ namesState: false }))]);
    expect(settle(d, { uniqueNames: new Set(["1"]) }).action).toBe("model");
  });
  it("keeps the township-city rule", () => {
    const d = dossier(gov({ gov_type: "township", name: "TOWNSHIP OF EDDYVILLE" }), [
      probe("https://eddyvilleil.gov/", read({ placeSite: "city of eddyville" })),
    ]);
    expect(settle(d, { uniqueNames: new Set(["1"]) }).action).toBe("model");
  });
  it("settleAll still refuses a site settled for two governments", () => {
    const a = dossier(gov({ id: "1" }), [page]);
    const b = dossier(gov({ id: "2" }), [page]);
    const out = settleAll([a, b], { uniqueNames: new Set(["1", "2"]) });
    expect(out.map((s) => s.action)).toEqual(["model", "model"]);
  });
  it("uniqueNameIds counts every type in the state", () => {
    const all = [
      gov({ id: "1", name: "CITY OF BUFFALO" }),
      gov({ id: "2", name: "TOWNSHIP OF BUFFALO", gov_type: "township" }),
      gov({ id: "3", name: "VILLAGE OF EDDYVILLE" }),
      gov({ id: "4", name: "VILLAGE OF EDDYVILLE", state: "KY" }),
    ];
    expect([...uniqueNameIds(all)].sort()).toEqual(["3", "4"]);
  });
});

describe("routeStepFour", () => {
  it("settled and skip routes need no model", () => {
    const ok = dossier(gov(), [probe("https://eddyvilleil.gov/", read({ namesCounty: true }))]);
    expect(routeStepFour(ok, settle(ok)).route).toBe("settled");
  });
  it("escalates to Haiku for a named reason, listing it", () => {
    const d = dossier(gov({ gov_type: "township", name: "TOWNSHIP OF COOPERSTOWN" }), [
      probe(
        "https://cooperstownnd.com/",
        read({ placeSite: "city of cooperstown", namesCounty: true }),
      ),
    ]);
    const r = routeStepFour(d, settle(d));
    expect(r).toEqual({ route: "haiku_escalation", reasons: ["shared_name_sibling"] });
  });
  it("a government with nothing at all goes to a Haiku search, not an escalation", () => {
    expect(routeStepFour(dossier(gov(), []), settle(dossier(gov(), []))).route).toBe(
      "haiku_search",
    );
  });
  it("two accepted hosts is several_candidates", () => {
    const d = dossier(gov(), [
      probe("https://a.org/", read({ namesState: false })),
      probe("https://b.org/", read({ namesState: false })),
    ]);
    expect(escalationReasons(d)).toContain("several_candidates");
  });
  it("a guessed address answering with an unrelated page is not a lapsed listing", () => {
    const d = dossier(gov(), [
      probe("https://eddyvilleil.org/", read({ verdict: "rejected", namesGovernment: false })),
    ]);
    expect(escalationReasons(d)).not.toContain("parked_hacked_or_lapsed");
    expect(routeStepFour(d, settle(d)).route).toBe("haiku_search");
  });
  it("a county-page link that was never fetched is not a reason; one that answered is", () => {
    const cp = (outcome: string, r?: PageRead): DossierFetch => ({
      url: "https://county.gov/eddyville",
      role: "county_page",
      why: "county page",
      outcome,
      ...(r ? { read: r } : {}),
    });
    expect(escalationReasons(dossier(gov(), [cp("http_404")]))).toEqual([]);
    expect(escalationReasons(dossier(gov(), [cp("fetched", read())]))).toContain(
      "shared_host_or_renamed",
    );
  });
  it("each reason can be emitted", () => {
    const cand = (
      r: PageRead,
      source = "census",
      url = "https://eddyville.org/",
    ): DossierFetch => ({
      url,
      role: "candidate",
      why: "listed",
      outcome: "fetched",
      source,
      ...(r ? { read: r } : {}),
    });
    const lapsed = cand(
      read({ verdict: "rejected", namesGovernment: false, reasons: ["parked_domain"] }),
    );
    const cases: [string, DossierFetch[]][] = [
      ["page_lacks_state_or_county", [probe("https://a.org/", read({ namesState: false }))]],
      ["shared_name_sibling", [probe("https://a.org/", read({ placeSite: "city of x" }))]],
      ["parked_hacked_or_lapsed", [lapsed]],
      ["empty_or_js_page", [cand(read({ verdict: "inconclusive", reasons: ["empty_page"] }))]],
      ["dissolution_hint", [cand(read({ title: "Village of Eddyville dissolved 2024" }))]],
      ["shared_host_or_renamed", [probe("https://x.sites.google.com/", read())]],
    ];
    for (const [reason, fetches] of cases)
      expect(escalationReasons(dossier(gov(), fetches)), reason).toContain(reason);
  });
  it("a guessed blank page and an ordinary 'annexation' title are not reasons", () => {
    const guessedBlank = probe(
      "https://x.org/",
      read({ namesGovernment: false, reasons: ["empty_page"] }),
    );
    const annex = probe(
      "https://y.org/",
      read({ title: "Eddyville annexation ordinance 2019", namesState: true, namesCounty: true }),
    );
    expect(escalationReasons(dossier(gov(), [guessedBlank, annex]))).toEqual([]);
  });
  it("a site settled for two governments routes as a shared-name escalation", () => {
    const page = probe("https://shared.example/", read({ namesCounty: true }));
    const a = dossier(gov({ id: "1" }), [page]);
    const b = dossier(gov({ id: "2" }), [page]);
    const settlements = settleAll([a, b]);
    const routed = routeStepFour(a, settlements[0]!);
    expect(routed.route).toBe("haiku_escalation");
    expect(routed.route === "haiku_escalation" && routed.reasons).toContain("shared_name_sibling");
  });
  it("the Indiana path is for towns and cities, not townships", () => {
    const twp = v3Leads(gov({ state: "IN", gov_type: "township", name: "TOWNSHIP OF WASHINGTON" }));
    expect(twp.some((l) => l.url.includes("in.gov/towns"))).toBe(false);
  });
  it("completeness: every reason is a distinct snake_case id and the model is haiku", () => {
    expect(new Set(ESCALATION_REASONS).size).toBe(7);
    expect(ESCALATION_REASONS.every((r) => /^[a-z_]+$/.test(r))).toBe(true);
    expect(STEP_FOUR_MODEL).toBe("haiku");
  });
});
