import { describe, expect, it } from "vitest";
import { REFUSED_URL_KINDS, isLoginPage, refusedUrl } from "../refused-urls.js";

// Shapes of the locations confirmed by 2026-11-26 that were sign-in pages or carried an email or a
// token (essential_locations; emails and tokens here are made up).
describe("refusedUrl", () => {
  it("refuses sign-in and single-sign-on addresses", () => {
    for (const url of [
      "https://us.cloudpermit.com/gov/login",
      "https://us.cloudpermit.com/gov/login?go=%2Fgov%2Fdashboard",
      "https://us.cloudpermit.com/login?go=%2Fdashboard",
      "https://aca-prod.accela.com/PALMDALE/Login.aspx",
      "https://login.citizenserve.com/Admin/Login.jsp",
      "https://www4.citizenserve.com/Portal/PortalController?Action=showLogin&ctzPagePrefix=Portal_&installationID=298",
      "https://web.mygov.us/login/",
      "https://web.mygov.us/authentication/login/",
      "https://bullochcountygaemployees.munisselfservice.com/login.aspx",
      "https://belknapnh.munisselfservice.com/ApplicantLogin.aspx?returnurl=~/EmploymentOpportunities/ApplicationEntry.aspx",
      "https://cpauthentication.civicplus.com/Identity/Account/Login?ReturnUrl=%2Fconnect%2Fauthorize%2Fcallback%3Fclient_id%3D17938cc8",
      "https://app.cityreporter.us/cityreporter/portalLogin?portalid=9BaQpW87rVtx63D",
      "https://permitlinkonline.com/csp/barkhamsted/DocumentLink.PublicLogin.cls",
      "http://eaglegroveia.frontdeskgworks.com/login.html",
      "https://vip.sdsos.gov/VIPLogin.aspx",
      "https://mymvd.iowadot.gov/Account/Login?ReturnUrl=%2fVoterRegistration",
      "https://app.enhancedvoting.com/login/Voter/Account/Login2?returnUrl=%2Flogin%2Fconnect%2Fauthorize%2Fcallback",
      "https://link.edgepilot.com/s/e80a1d77/q_N2p?u=https://us.cloudpermit.com/login",
      "https://x.gov/users/sign_in",
      "https://x.gov/account/signon",
      "https://x.gov/wp-login.php",
      "https://x.gov/sso/start",
      "https://idp.x.gov/saml2/idp/SSOService.php",
    ])
      expect(refusedUrl(url), url).toBe("login");
  });

  it("refuses an address carrying an email address, plain or encoded", () => {
    for (const url of [
      "https://ecode360.com/login/confirmed/jane.doe@example.net/LA3343",
      "https://gcc02.safelinks.protection.outlook.com/?url=https%3A%2F%2Ftigardor-energovweb.tylerhost.net%2Fapps%2FSelfService&data=05%7C02%7Cjdoe%40example.gov%7C25aea977",
      "https://townofx.gov/wp-content/uploads/2025/12/scanner.jdoe@example.net_20251210_1.pdf",
      "https://www.x.gov/mailto&#x3a;clerk@x.gov",
      "https://user:secret@x.gov/budget",
      // A stray "%" elsewhere, or deeper encoding, must not hide it.
      "https://www.city.gov/news?share=person%40example.net&x=100%",
      "https://www.city.gov/news?share=person%252540example.net",
    ])
      expect(refusedUrl(url), url).toBe("email");
  });

  it("refuses a query carrying a nonce, a token or a credential", () => {
    for (const url of [
      "https://www.kimballtownship.info/?page_id=6807&#038;preview_id=6807&#038;preview_nonce=0de147730f&#038;preview=true",
      "https://sosmt.gov/wp-admin/admin-ajax.php?action=wpfd&task=file.download&wpfd_file_id=57492&token=396efffc86fba",
      "https://x.gov/budget?access_token=abc",
      "https://bucket.s3.amazonaws.com/budget.pdf?X-Amz-Signature=ab&X-Amz-Credential=cd",
      "https://x.gov/budget?access-token=abc",
      "https://x.gov/callback#access_token=abc",
      "https://x.gov/?a=1&#x26;nonce=abc",
      "https://cdn.x.gov/agenda.pdf?Expires=1&Signature=abc&Key-Pair-Id=K1",
      "https://x.blob.core.windows.net/docs/agenda.pdf?sv=2022-11-02&sig=abc",
    ])
      expect(refusedUrl(url), url).toBe("secret");
  });

  it("keeps ordinary civic pages, including ones whose words merely contain 'login' or 'auth'", () => {
    for (const url of [
      "https://www.louisacounty.gov/1234/Authority-Minutes",
      "https://bangorborough.org/authority-agendas-minutes/",
      "https://www.imlaycity.org/authorities-boards-commissions/meeting-minutes/",
      "https://villageofgreenisland.com/gipa/authority-budget-office-requirements/",
      "https://cityofcrisfield.com/author/crisfield-news/",
      "https://x.gov/library/catalogInfo",
      "https://x.gov/blogindex/budget",
      "https://x.gov/design-in-progress/permits",
      "https://x.gov/departments/clerk/elections/voter-registration",
      "https://x.gov/images/name.removed@2x.png",
      // Laserfiche WebLink signs the public in anonymously; a hearing's sign-in sheet; paging.
      "https://records.cityofx.gov/WebLink/Login.aspx?dbid=0&repo=CityofX",
      "https://x.gov/DocumentCenter/View/123/Public-Hearing-Sign-In-Sheet-PDF",
      "https://x.gov/agendas?pageToken=abc",
      // A sign permit or ordinance is not a sign-on.
      "https://x.gov/DocumentCenter/View/123/Sign-on-Building-Permit-Application",
      "https://x.gov/permits/sign-on-premise",
      "https://x.gov/ordinances/sign_on_public_property.pdf",
      // An anonymous session id is nobody's secret: GovQA records portals carry one.
      "https://cityx.govqa.us/WEBAPP/_rs/(S(abc123xyz))/supporthome.aspx?sSessionID=",
      "https://www.city.gov/web/guest/agendas;jsessionid=ABCDEF0123456789",
      // A newsletter or alert sign-up is a notices page, and a signed exit link names the code.
      "https://www.delraybeachfl.gov/i-want-to/sign-up/city-news",
      "https://www.hickman.ne.gov/vnews/display.v?page=vlist_signup",
      "https://www.argylewi.gov/leaving-this-site/?u=https%3A%2F%2Fecode360.com%2FAR3040%2Fhome&t=1794062720&sig=c40b",
      "https://www.mitchellcity.net/cms/one.aspx?portalId=11366508&pageId=11366524",
      "https://cityx.legistar.com/Calendar.aspx",
      "https://summitcountyoh.munisselfservice.com/vss/",
      "https://ecode360.com/AB1234",
      "not a url",
    ])
      expect(refusedUrl(url), url).toBeNull();
  });

  it("stays fast on a very long link", () => {
    const long = `https://x.gov/${"a".repeat(32_000)}/@${"a.".repeat(16_000)}`;
    const start = Date.now();
    refusedUrl(long);
    expect(Date.now() - start).toBeLessThan(200);
  });

  it("names only known kinds", () => {
    expect(REFUSED_URL_KINDS).toEqual(["login", "email", "secret"]);
  });
});

describe("isLoginPage", () => {
  const form = `<form><input type="text" name="u"><input type="password" name="p"></form>`;
  it("needs a password field and a lead that says sign in", () => {
    expect(isLoginPage(form, "Log In | Tyler Munis Self Service")).toBe(true);
    expect(isLoginPage(form, "Employee Self Service")).toBe(true);
    expect(isLoginPage(`<input type='password'>`, "Sign in to Cloudpermit")).toBe(true);
    // A member-login widget on a content page leaves its title alone.
    expect(isLoginPage(form, "Agendas & Minutes | Union Township")).toBe(false);
    expect(isLoginPage("<p>no form</p>", "Log In")).toBe(false);
  });
});
