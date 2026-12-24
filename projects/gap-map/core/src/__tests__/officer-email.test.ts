// An office's mailbox on the site's own domain (Clerk@lexingtonga.org) is government evidence;
// generic and foreign-domain addresses are not (2026-11-29, tasks/odw-officer-email-evidence).
import { describe, it, expect } from "vitest";
import {
  assessHomepage,
  atSiteRoot,
  contactLinkFor,
  isOfficeMailbox,
  linkedCivicService,
  OFFICER_EMAIL,
  officerEmailOn,
  PLACE_ORG_TITLE,
  type FetchedPage,
  type GovernmentIdentity,
} from "../website-assess.js";
import { acceptOnSource, followCivicLink } from "../website-verify.js";
import { getterFor } from "./polite-test.js";

const lexington: GovernmentIdentity = {
  name: "CITY OF LEXINGTON",
  gov_type: "municipal",
  state: "GA",
};

/** lexingtonga.org's homepage shape: a "historic village" title, history and events, a Contact link. */
const STORY = (
  "Lexington is one of Georgia's most beautiful historic villages. Walk the streets, see the old " +
  "homes and churches, visit the museum, plan a stay and enjoy our festivals and events. "
).repeat(8);
const LEX_HOME = (extra = "") => `<html><head>
<title>Lexington, Georgia &#8211; Come visit one of Georgia&#039;s most beautiful historic villages</title>
</head><body><nav><a href="https://lexingtonga.org/city-map/">City Map</a>
<a href="https://lexingtonga.org/business-directory/">Business Directory</a>
<a href="https://lexingtonga.org/contact/"><span class="label">City Directory</span></a></nav>
<p>Lexington, Georgia. ${STORY}</p>${extra}</body></html>`;
const LEX_CONTACT = `<html><head><title>Contact &#8211; Lexington, Georgia</title></head><body>
<p>City Hall, Lexington, Georgia. Questions? Email the clerk at
<a href="mailto:Clerk@lexingtonga.org">Clerk@lexingtonga.org</a> or the mayor at Mayor@lexingtonga.org.
Fire chief: name.removed@lexingtonga.org. Web design: name.removed@apostrophegraphics.com</p></body></html>`;

const home = (body: string, finalUrl = "https://lexingtonga.org/"): FetchedPage => ({
  status: 200,
  finalUrl,
  contentType: "text/html",
  body,
});

/** A fetch stand-in serving `pages` by URL (robots.txt 404 unless given); records each URL. */
function siteFetch(pages: Record<string, string>) {
  const urls: string[] = [];
  const fn = ((input: string) => {
    urls.push(input);
    const p = pages[input];
    if (p === undefined) return Promise.resolve(new Response("not found", { status: 404 }));
    return Promise.resolve(
      Object.defineProperty(new Response(p, { status: 200 }), "url", { value: input }),
    );
  }) as unknown as typeof fetch;
  return { fn, urls };
}

const CONTACT_FROM = { homeUrl: "https://lexingtonga.org/", contactPage: true };

/** Cloudflare's obfuscation of an address with XOR key `key`. */
const cfEncode = (email: string, key = 0x5a) =>
  key.toString(16).padStart(2, "0") +
  [...email].map((c) => (c.charCodeAt(0) ^ key).toString(16).padStart(2, "0")).join("");

describe("isOfficeMailbox", () => {
  it("names an office", () => {
    for (const local of [
      "clerk",
      "Clerk",
      "cityclerk",
      "town.clerk",
      "clerk2",
      "mayor",
      "citytreasurer",
      "villagetrustees",
      "cityhall",
      "recorder",
      "towncouncil",
      "zoning",
      "utilitybilling",
      "cityoffice",
      "townadmin",
      "villagemanager",
      "cityadministrator",
      "townshipsupervisor",
    ])
      expect(isOfficeMailbox(local), local).toBe(true);
  });

  it("generic and personal mailboxes are not an office", () => {
    for (const local of [
      "info",
      "contact",
      "admin",
      "office",
      "webmaster",
      "hello",
      "support",
      "manager",
      "administrator",
      "editor",
      "sales",
      "linda",
      "lindaparish1012",
      "news",
      "events",
      "visit",
      "privacy",
      "abuse",
      // a club's, a foundation's or an arts council's as often as a town's
      "treasurer",
      "council",
      "trustees",
      "board",
      "president",
      "secretary",
      // whole words only: a surname, a district's or a lodge's clerk, a venue
      "dmayorga",
      "amayor",
      "sclerkin",
      "boardclerk",
      "lodgeclerk",
      "deliclerk",
      "townhall",
    ])
      expect(isOfficeMailbox(local), local).toBe(false);
  });
});

describe("officerEmailOn", () => {
  it("finds an office address on the site's own domain", () => {
    expect(
      officerEmailOn(LEX_CONTACT, "https://lexingtonga.org/contact/", "https://lexingtonga.org/"),
    ).toBe("clerk@lexingtonga.org");
    expect(officerEmailOn("<p>mayor@lexingtonga.org</p>", "https://www.lexingtonga.org/")).toBe(
      "mayor@lexingtonga.org",
    );
    // The site's own mail subdomain counts.
    expect(officerEmailOn("<p>clerk@mail.lexingtonga.org</p>", "https://lexingtonga.org/")).toBe(
      "clerk@mail.lexingtonga.org",
    );
    // Entity-encoded and URL-encoded @.
    expect(officerEmailOn("<a>clerk&#64;lexingtonga.org</a>", "https://lexingtonga.org/")).toBe(
      "clerk@lexingtonga.org",
    );
    expect(
      officerEmailOn('<a href="mailto:clerk%40lexingtonga.org">x</a>', "https://lexingtonga.org/"),
    ).toBe("clerk@lexingtonga.org");
  });

  it("decodes Cloudflare-obfuscated addresses", () => {
    const hex = cfEncode("clerk@lexingtonga.org");
    expect(
      officerEmailOn(
        `<a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${hex}">[email&#160;protected]</a>`,
        "https://lexingtonga.org/",
      ),
    ).toBe("clerk@lexingtonga.org");
    expect(
      officerEmailOn(
        `<a href="/cdn-cgi/l/email-protection#${cfEncode("mayor@lexingtonga.org", 0x13)}">Email</a>`,
        "https://lexingtonga.org/",
      ),
    ).toBe("mayor@lexingtonga.org");
    expect(
      officerEmailOn(
        `<span data-cfemail="${cfEncode("info@lexingtonga.org")}"></span>`,
        "https://lexingtonga.org/",
      ),
    ).toBeNull();
  });

  it("generic mailboxes on the own domain do not count (content farms list contact@ / info@)", () => {
    expect(
      officerEmailOn(
        "<p>info@lexingtonga.org contact@lexingtonga.org admin@lexingtonga.org office@lexingtonga.org webmaster@lexingtonga.org</p>",
        "https://lexingtonga.org/",
      ),
    ).toBeNull();
  });

  it("an office address on another domain does not count", () => {
    for (const html of [
      "<p>someone@gmail.com</p>",
      "<p>mayor@cityofathensga.gov</p>",
      "<p>clerk@lexingtonga.org.evil.com</p>",
      "<p>clerk@notlexingtonga.org</p>",
    ])
      expect(officerEmailOn(html, "https://lexingtonga.org/"), html).toBeNull();
    // A shared host's own mail domain is not the site's.
    expect(officerEmailOn("<p>clerk@wixsite.com</p>", "https://lexington.wixsite.com/")).toBeNull();
  });

  it("a page off its host's root does not own the host's mail domain (an ISP's page on the town)", () => {
    // cyberlodg.com/mlcity/: a Kansas ISP's page on Medicine Lodge, cityclerk@cyberlodg.com.
    expect(
      officerEmailOn("<p>cityclerk@cyberlodg.com</p>", "http://www.cyberlodg.com/mlcity/"),
    ).toBeNull();
    // A page linked from a root homepage is judged by the homepage.
    expect(
      officerEmailOn(
        "<p>clerk@lexingtonga.org</p>",
        "https://lexingtonga.org/contact/",
        "https://lexingtonga.org/",
      ),
    ).toBe("clerk@lexingtonga.org");
    expect(
      officerEmailOn(
        "<p>clerk@masslocal.com</p>",
        "https://masslocal.com/erving/contact",
        "https://masslocal.com/erving/",
      ),
    ).toBeNull();
  });

  it("atSiteRoot", () => {
    for (const u of [
      "https://x.org/",
      "https://x.org",
      "https://x.org/index.html",
      "https://x.org/en",
      "https://x.org/default.aspx",
    ])
      expect(atSiteRoot(u), u).toBe(true);
    for (const u of [
      "https://x.org/mlcity/",
      "https://x.org/erving/",
      "https://sites.google.com/site/lakewood/",
      "https://x.org/1414/Portal",
    ])
      expect(atSiteRoot(u), u).toBe(false);
    // Only real language codes: a shared host filing towns under two letters is no root.
    for (const u of ["https://isp.com/ga/", "https://isp.com/ml/"])
      expect(atSiteRoot(u), u).toBe(false);
    for (const u of ["https://x.org/es/", "https://x.org/en-us"])
      expect(atSiteRoot(u), u).toBe(true);
  });

  it("the address must be on the homepage's own host, not where a linked page landed", () => {
    expect(
      officerEmailOn(
        "<p>cityclerk@isp.com</p>",
        "https://isp.com/contact",
        "https://lexington.isp.com/",
      ),
    ).toBeNull();
    expect(
      officerEmailOn(
        "<p>clerk@lexington.isp.com</p>",
        "https://lexington.isp.com/contact",
        "https://lexington.isp.com/",
      ),
    ).toBe("clerk@lexington.isp.com");
  });

  it("a file or image name with an @ is no address", () => {
    expect(
      officerEmailOn('<img src="name.removed@2x.png">', "https://lexingtonga.org/"),
    ).toBeNull();
  });
});

describe("assessHomepage: an office address is government evidence", () => {
  it("without one, Lexington's homepage is inconclusive with a listing doubt", () => {
    const a = assessHomepage(lexington, home(LEX_HOME()));
    expect(a.verdict).toBe("inconclusive");
    expect(a.reasons).toContain("no_government_evidence");
    expect(a.reasons).toContain(PLACE_ORG_TITLE);
    expect(a.reasons).not.toContain(OFFICER_EMAIL);
  });

  it("with the clerk's address on the homepage, it is accepted", () => {
    const a = assessHomepage(lexington, home(LEX_HOME("<footer>Clerk@lexingtonga.org</footer>")));
    expect(a.verdict).toBe("accepted");
    expect(a.reasons).toContain(OFFICER_EMAIL);
  });

  it("a generic or other-domain address changes nothing", () => {
    for (const extra of [
      "<footer>info@lexingtonga.org contact@lexingtonga.org</footer>",
      "<footer>someone@gmail.com mayor@othertown.org</footer>",
    ]) {
      const a = assessHomepage(lexington, home(LEX_HOME(extra)));
      expect(a.verdict, extra).toBe("inconclusive");
      expect(a.reasons, extra).not.toContain(OFFICER_EMAIL);
    }
  });

  it("a club's treasurer@ on its own domain is no government evidence", () => {
    const a = assessHomepage(
      lexington,
      home(
        `<html><head><title>Lexington Community Club | Lexington, Georgia</title></head><body><p>${STORY} Dues to treasurer@lexingtoncommunityclub.org</p></body></html>`,
        "https://lexingtoncommunityclub.org/",
      ),
    );
    expect(a.verdict).toBe("inconclusive");
    expect(a.reasons).not.toContain(OFFICER_EMAIL);
  });

  it("an organisation that keeps its own clerk is no government (cemetery, lodge, district, venue)", () => {
    for (const [title, host, email] of [
      ["Lexington Cemetery Association", "lexingtoncemetery.org", "clerk"],
      ["Lexington Masonic Lodge No. 12", "lexingtonlodge.org", "clerk"],
      ["Lexington Fire District", "lexingtonfire.org", "clerk"],
      ["Lexington Town Hall Events", "lexingtontownhall.com", "cityhall"],
      ["Lexington Dental", "lexingtondental.com", "dmayorga"],
      ["Lexington Historical Society", "lexingtonhistory.org", "clerk"],
    ]) {
      const a = assessHomepage(
        lexington,
        home(
          `<html><head><title>${title} | Lexington, Georgia</title></head><body><p>${STORY} ${email}@${host}</p></body></html>`,
          `https://${host}/`,
        ),
      );
      expect(a.verdict, title).not.toBe("accepted");
      expect(a.reasons, title).not.toContain(OFFICER_EMAIL);
    }
  });

  it("an office address does not rescue a page without the name", () => {
    const a = assessHomepage(
      lexington,
      home(
        "<html><head><title>Best Recipes</title></head><body><p>Cooking tips. clerk@recipes.example</p></body></html>",
        "https://recipes.example/",
      ),
    );
    expect(a.verdict).not.toBe("accepted");
  });
});

describe("linkedCivicService: officer email", () => {
  it("clears on an office address", () => {
    expect(
      linkedCivicService(lexington, LEX_CONTACT, "https://lexingtonga.org/contact/", CONTACT_FROM),
    ).toEqual({
      cleared: true,
      reason: "linked_officer_email",
    });
  });

  it("a contact page without one does not clear, however many service words it has", () => {
    const html =
      "<p>City Hall, the mayor, the council and the clerk meet at the courthouse. Pay your water bill. " +
      "Write to info@lexingtonga.org</p>";
    expect(
      linkedCivicService(lexington, html, "https://lexingtonga.org/contact/", CONTACT_FROM),
    ).toEqual({
      cleared: false,
      reason: "linked_no_officer_email",
    });
    // The same words on a government-section page still clear (the #203 rule).
    expect(linkedCivicService(lexington, html, "https://lexingtonga.org/government/").cleared).toBe(
      true,
    );
  });

  it("a government-section page clears on an office address alone", () => {
    const html = "<p>Welcome. Write to clerk@lexingtonga.org</p>";
    expect(
      linkedCivicService(lexington, html, "https://lexingtonga.org/government/", {
        homeUrl: "https://lexingtonga.org/",
        contactPage: false,
      }),
    ).toEqual({ cleared: true, reason: "linked_officer_email" });
    // Not when the homepage sits under a shared host's path.
    expect(
      linkedCivicService(
        lexington,
        html.replace("lexingtonga.org", "isp.com"),
        "https://isp.com/lex/government/",
        {
          homeUrl: "https://isp.com/lex/",
          contactPage: false,
        },
      ).cleared,
    ).toBe(false);
  });

  it("a page that defers to another site of the town stays, office address or not", () => {
    const html = `${LEX_CONTACT}<a href="https://lexingtongagov.weebly.com/">City of Lexington</a>`;
    expect(
      linkedCivicService(lexington, html, "https://lexingtonga.org/contact/", CONTACT_FROM).cleared,
    ).toBe(false);
  });
});

describe("contactLinkFor", () => {
  it("finds the same-site contact link by its text or its path", () => {
    expect(contactLinkFor('<a href="/page-12">Contact Us</a>', "https://lexingtonga.org/")).toBe(
      "https://lexingtonga.org/page-12",
    );
    expect(
      contactLinkFor('<a href="/about/contact-us.html">Reach us</a>', "https://lexingtonga.org/"),
    ).toBe("https://lexingtonga.org/about/contact-us.html");
    expect(contactLinkFor('<a href="/who">Town Directory</a>', "https://lexingtonga.org/")).toBe(
      "https://lexingtonga.org/who",
    );
    expect(contactLinkFor(LEX_HOME(), "https://lexingtonga.org/")).toBe(
      "https://lexingtonga.org/contact/",
    );
    expect(
      contactLinkFor('<a href="/contact-us">Contact Us</a>', "https://www.lexingtonga.org/"),
    ).toBe("https://www.lexingtonga.org/contact-us");
  });

  it("ignores other sites and other link texts", () => {
    expect(
      contactLinkFor('<a href="https://wix.com/contact">Contact</a>', "https://lexingtonga.org/"),
    ).toBeNull();
    expect(
      contactLinkFor('<a href="/sponsors">Contact our sponsors</a>', "https://lexingtonga.org/"),
    ).toBeNull();
    expect(
      contactLinkFor(
        '<a href="/business-directory/">Business Directory</a>',
        "https://lexingtonga.org/",
      ),
    ).toBeNull();
  });
});

describe("followCivicLink: the contact page fallback (Lexington GA)", () => {
  it("a listed homepage with only a Contact link is accepted on the clerk's address there", async () => {
    const p = home(LEX_HOME());
    const a = assessHomepage(lexington, p);
    const { fn, urls } = siteFetch({ "https://lexingtonga.org/contact/": LEX_CONTACT });
    const { assessment } = await followCivicLink(getterFor(fn), lexington, p, a);
    expect(acceptOnSource("directory", a).verdict).toBe("inconclusive");
    expect(acceptOnSource("directory", assessment).verdict).toBe("accepted");
    expect(assessment.reasons).toContain("linked_civic:/contact/");
    expect(urls).toEqual([
      "https://lexingtonga.org/robots.txt",
      "https://lexingtonga.org/contact/",
    ]);
  });

  it("a homepage off its host's root follows no contact link", async () => {
    const p = home(
      LEX_HOME().replaceAll("https://lexingtonga.org/", "https://isp.example/lexington/"),
      "https://isp.example/lexington/",
    );
    const a = assessHomepage(lexington, p);
    const { fn, urls } = siteFetch({
      "https://isp.example/lexington/contact/": LEX_CONTACT.replaceAll(
        "lexingtonga.org",
        "isp.example",
      ),
    });
    const { assessment } = await followCivicLink(getterFor(fn), lexington, p, a);
    expect(urls).toEqual([]);
    expect(acceptOnSource("directory", assessment).verdict).toBe("inconclusive");
  });

  it("an organisation's listed homepage is not cleared by its own clerk's address", async () => {
    const orgs: [string, string][] = [
      ["Lexington Cemetery Association", "lexingtoncemetery.org"],
      ["Lexington Community Club", "lexingtonclub.org"],
    ];
    for (const [title, host] of orgs) {
      const body = `<html><head><title>${title}</title></head><body><nav><a href="/contact/">Contact Us</a></nav><p>Lexington, Georgia. ${STORY}</p></body></html>`;
      const p = home(body, `https://${host}/`);
      const a = assessHomepage(lexington, p);
      const contact = `<p>Write to clerk@${host}</p>`;
      const { fn } = siteFetch({ [`https://${host}/contact/`]: contact });
      const { assessment } = await followCivicLink(getterFor(fn), lexington, p, a);
      expect(acceptOnSource("directory", assessment).verdict, title).toBe("inconclusive");
      // Nor through a government-section page on such a site.
      expect(
        linkedCivicService(lexington, contact, `https://${host}/government/`, {
          homeUrl: `https://${host}/`,
          homeTitle: title,
          contactPage: false,
        }).reason,
        title,
      ).not.toBe("linked_officer_email");
    }
  });

  it("a contact page with only generic addresses leaves the doubt standing", async () => {
    const p = home(LEX_HOME());
    const a = assessHomepage(lexington, p);
    const { fn } = siteFetch({
      "https://lexingtonga.org/contact/":
        "<p>Visit City Hall and meet the mayor and council. Email info@lexingtonga.org</p>",
    });
    const { assessment } = await followCivicLink(getterFor(fn), lexington, p, a);
    expect(acceptOnSource("directory", assessment).verdict).toBe("inconclusive");
    expect(assessment.reasons).toContain("linked_no_officer_email");
  });

  it("a government-section link is followed before the contact link", async () => {
    const body = LEX_HOME().replace(
      '<a href="https://lexingtonga.org/contact/"><span class="label">City Directory</span></a>',
      '<a href="https://lexingtonga.org/contact/">City Directory</a><a href="/government/">Government</a>',
    );
    const p = home(body);
    const a = assessHomepage(lexington, p);
    const { fn, urls } = siteFetch({});
    await followCivicLink(getterFor(fn), lexington, p, a);
    expect(urls).toContain("https://lexingtonga.org/government/");
    expect(urls).not.toContain("https://lexingtonga.org/contact/");
  });
});
