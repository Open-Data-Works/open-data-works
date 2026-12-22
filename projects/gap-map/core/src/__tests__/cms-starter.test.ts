// A freshly installed CMS with a town's name typed in is not the town's website: casetownship.org
// was accepted on its title, host and text, and held only WordPress's first post.
import { describe, it, expect } from "vitest";
import { assessHomepage } from "../website-assess.js";

const GOV = {
  name: "TOWNSHIP OF CASE",
  state: "MI",
  gov_type: "township",
  county_name: "PRESQUE ISLE",
};
const read = (body: string, more: { status?: number; finalUrl?: string } = {}) =>
  assessHomepage(GOV, {
    status: 200,
    finalUrl: "https://casetownship.org/",
    contentType: "text/html",
    body: `<html><head><title>Case Township &#8211; Case Township</title></head><body>${body}</body></html>`,
    ...more,
  });
const POST =
  "<h2>Hello world!</h2><p>Welcome to WordPress. This is your first post. Edit or delete it, then start writing!</p>";

describe("a CMS's starter page", () => {
  it.each([
    ["first post", `<a>Case Township</a> <a>Sample Page</a> ${POST} Twenty Twenty-Five`],
    [
      "sample page whole",
      "<p>This is an example page. It&#8217;s different from a blog post because it will stay in one place. Hi there! I&#8217;m a bike messenger by day. You should go to your dashboard to delete this page. Have fun!</p>",
    ],
  ])("is a placeholder: %s", (_, body) => {
    expect(read(body)).toMatchObject({
      verdict: "rejected",
      reasons: ["placeholder_page", "cms_starter"],
    });
  });
  it.each([
    ["civic words", `<nav>Board Agendas Minutes Clerk</nav>${POST}`],
    ["when it meets", `<p>Meetings are the second Monday at 7 pm at the fire hall.</p>${POST}`],
    ["a street address", `<p>123 Main Street, Onaway, Michigan 49765. Tuesday 9 to 12.</p>${POST}`],
    ["a phone number", `Case Township Hall 989-555-0100 ${POST}`],
    ["an address", `Case Township, 1 Main St, Millersburg, MI 49759 ${POST}`],
    ["content of its own", `${POST}${"Case Township was settled by farmers. ".repeat(40)}`],
  ])("is a site when the first post was left on one with %s", (_, body) => {
    expect(read(body).verdict).toBe("accepted");
  });
});

describe("other answers that are not a homepage", () => {
  it("reads a 405 as a wall: only a firewall refuses to serve a homepage", () => {
    expect(read("Not allowed", { status: 405 })).toMatchObject({
      verdict: "inconclusive",
      reasons: ["blocked:http_405"],
    });
  });
  it("never takes a statistics site's page about the place", () => {
    expect(
      read("Case Township Michigan population", {
        finalUrl: "https://worldpopulationreview.com/us-cities/michigan/case",
      }).reasons[0],
    ).toBe("aggregator_site");
  });
});
