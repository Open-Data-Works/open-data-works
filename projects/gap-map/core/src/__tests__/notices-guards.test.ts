import { describe, expect, it } from "vitest";
import { VERIFY_REASONS, checkPage } from "../essentials-verify.js";
import type { VerifyPage } from "../essentials-verify.js";

const filler = (n = 12) =>
  "Residents may read the latest items from the village office here. ".repeat(n);

const html = (title: string, h1: string, body: string): string =>
  `<html><head><title>${title}</title></head><body><nav><a href="/">Home</a></nav><h1>${h1}</h1><p>${body}</p></body></html>`;

const page = (over: Partial<VerifyPage> = {}): VerifyPage => ({
  category: "notices_news",
  url: "https://village.gov/news",
  access: "ok",
  status: 200,
  contentType: "text/html",
  body: html("News | Village of X", "News", filler()),
  hostKind: "own_site",
  ...over,
});

describe("notices guards (2026-12-14 re-check)", () => {
  it("confirms an ordinary news page", () => {
    expect(checkPage(page())).toEqual({ verdict: "confirmed", reason: "heading_match" });
  });

  it("rejects a state agency's page on another site", () => {
    const out = checkPage(
      page({
        url: "https://health.ohio.gov/news",
        hostKind: "other_site",
        body: html("News | Ohio Department of Health", "News", filler()),
      }),
    );
    expect(out).toEqual({ verdict: "rejected", reason: "notices_state_agency" });
  });

  it("keeps a state host when it is the government's own site", () => {
    const out = checkPage(page({ url: "https://auburn.ky.gov/news", hostKind: "own_site" }));
    expect(out.verdict).toBe("confirmed");
  });

  it("keeps a county's notices on another non-state site", () => {
    const out = checkPage(page({ url: "https://countyx.org/news", hostKind: "other_site" }));
    expect(out.verdict).toBe("confirmed");
  });

  it.each([
    "No posts found.",
    "There are no current notices.",
    "No news items to display at this time.",
    "Nothing to display",
  ])("rejects an empty template: %s", (msg) => {
    const out = checkPage(page({ body: html("News | X", "News", `${msg} ${filler()}`) }));
    expect(out).toEqual({ verdict: "rejected", reason: "notices_no_posts" });
  });

  it.each([
    "Legal notices are published in the Herald; there is no public notice fee.",
    "Nothing posted on this website constitutes legal advice.",
  ])("keeps ordinary sentences: %s", (msg) => {
    const out = checkPage(page({ body: html("News | X", "News", `${msg} ${filler()}`) }));
    expect(out.verdict).toBe("confirmed");
  });

  it("keeps a long page with one empty section", () => {
    const out = checkPage(
      page({
        body: html(
          "Public Notices | X",
          "Public Notices",
          `There are no notices at this time. ${filler(60)}`,
        ),
      }),
    );
    expect(out.verdict).toBe("confirmed");
  });

  it.each([
    "Legal Ads & Bids",
    "Bids and Public Hearings",
    "Legal Advertisements and Bid Opportunities",
  ])("keeps a legal-notices title: %s", (title) => {
    const out = checkPage(
      page({ body: html(`${title} | X`, title, `See public notices below. ${filler()}`) }),
    );
    expect(out.verdict).toBe("confirmed");
  });

  it("treats an undefined or vendor host kind as another site on a state host", () => {
    for (const hostKind of [undefined, "vendor"])
      expect(checkPage(page({ url: "https://health.ohio.gov/news", hostKind })).reason).toBe(
        "notices_state_agency",
      );
  });

  it("does not read 'no posts' deep in a long page", () => {
    const out = checkPage(
      page({ body: html("News | X", "News", `${filler(80)} Old items: no posts found for 2019.`) }),
    );
    expect(out.verdict).toBe("confirmed");
  });

  it("rejects a bids and forms page that names no notices", () => {
    const out = checkPage(
      page({
        url: "https://village.gov/news/bids",
        body: html(
          "Bids & Forms | Village of X",
          "Bids and Forms",
          `See public notices, legal notices and hearing notices below. ${filler()}`,
        ),
      }),
    );
    expect(out).toEqual({ verdict: "rejected", reason: "notices_off_topic" });
  });

  it("keeps a page titled 'Public Notices and Bids'", () => {
    const out = checkPage(
      page({ body: html("Public Notices and Bids | X", "Public Notices and Bids", filler()) }),
    );
    expect(out.verdict).toBe("confirmed");
  });

  it("does not apply to other categories", () => {
    const out = checkPage(
      page({
        category: "meetings",
        url: "https://village.gov/agendas",
        body: html("Agendas & Minutes | X", "Agendas & Minutes", `No posts found. ${filler()}`),
      }),
    );
    expect(out.verdict).toBe("confirmed");
  });

  it("has every reason in the registry", () => {
    for (const r of ["notices_state_agency", "notices_no_posts", "notices_off_topic"])
      expect(VERIFY_REASONS).toContain(r);
  });
});

describe("notices guards (2026-12-20 re-check)", () => {
  // A CivicPlus News Flash page: its items are server-built links to /m/newsflash/home/detail/<id>
  // (older sites: CivicAlerts.aspx?AID=<id>). 2026-12-20 check: two of these were confirmed with
  // no item at all, raw or rendered; every one judged right linked at least one item.
  const newsFlash = (items: string) =>
    `<html><head><title>News Flash • Union City, MI</title></head><body><h1>News Flash</h1>` +
    `<p>News Flash provides the latest community news, announcements, and updates. Browse recent ` +
    `articles or use the category filters to view news related to specific topics.</p>${items}` +
    `<p>${filler()}</p></body></html>`;

  it("rejects a News Flash page that lists no item", () => {
    const out = checkPage(
      page({
        url: "https://www.example-city.gov/CivicAlerts.aspx",
        finalUrl: "https://www.example-city.gov/m/newsflash",
        body: newsFlash(""),
      }),
    );
    expect(out).toEqual({ verdict: "rejected", reason: "notices_no_posts" });
  });

  it.each([
    '<a href="/m/newsflash/home/detail/1129">Leaf pickup starts Monday</a>',
    '<a href="https://www.example-city.gov/CivicAlerts.aspx?AID=412">Water main flushing</a>',
  ])("keeps a News Flash page with an item: %s", (item) => {
    const out = checkPage(
      page({ url: "https://www.example-city.gov/m/newsflash?cat=1", body: newsFlash(item) }),
    );
    expect(out.verdict).toBe("confirmed");
  });

  it("leaves a News Flash item page to the other checks", () => {
    const out = checkPage(
      page({
        url: "https://www.example-city.gov/CivicAlerts.aspx?AID=412",
        finalUrl: "https://www.example-city.gov/m/newsflash/home/detail/412",
        body: newsFlash('<a href="/CivicAlerts.aspx?CID=3">More news</a>'),
      }),
    );
    expect(out.reason).not.toBe("notices_no_posts");
  });

  it("does not count items on a page that is not a News Flash page", () => {
    const out = checkPage(page({ url: "https://village.gov/news" }));
    expect(out.verdict).toBe("confirmed");
  });

  it.each(["NO OPEN PUBLIC NOTICES AT THIS TIME", "There are no pending notices at this time."])(
    "rejects an empty template: %s",
    (msg) => {
      const out = checkPage(
        page({ body: html("Public Notices | X", "Public Notices", `${msg} ${filler()}`) }),
      );
      expect(out).toEqual({ verdict: "rejected", reason: "notices_no_posts" });
    },
  );
});
