/**
 * Standard search v3 (Desk drafts/odw-cheaper-step4-v2, principal's ruling 2026-12-13: keep
 * accuracy; step 4 moves from Sonnet to Haiku). Rules decide everything they can; a model reads
 * only what is left.
 *
 * - `v3Leads`: step 3's extra addresses (state .gov subdomains, state platform paths, vendor
 *   subdomains), fetched with the same etiquette as every probe.
 * - `uniqueNameIds`: governments whose name no other government in their state shares, so a
 *   guessed page need not name the county (settle's `uniqueNames`).
 * - `routeStepFour`: the one place that decides who looks at a government after the scripts:
 *   settled, skipped, a Haiku escalation for one of `ESCALATION_REASONS`, or a Haiku search for a
 *   government the scripts left with no answer. Nothing is routed to Sonnet.
 * @module
 */
import {
  bareName,
  type Dossier,
  type DossierFetch,
  type DossierLead,
  type DossierSubject,
} from "./directory-dossier.js";
import { lapsedListing, type Settlement } from "./standard-search.js";
import { STATE_NAMES } from "./website-assess.js";

/** Recorded on v3 files; the verifier and the not found record are unchanged. */
export const STANDARD_SEARCH_V3_VERSION = "standard-search-v3";

/** The model step 4 runs on in v3 (principal's ruling 2026-12-13). */
export const STEP_FOUR_MODEL = "haiku";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Vendor subdomain templates: `{l}` is a name label, `{type}` the type word. */
export const VENDOR_SUBDOMAINS: readonly { id: string; pattern: string }[] = [
  { id: "myruralwater", pattern: "https://villageof{l}.myruralwater.com/" },
  { id: "myruralwater_the", pattern: "https://thevillageof{l}.myruralwater.com/" },
  { id: "municipalimpact", pattern: "https://{l}.municipalimpact.com/" },
];

/** States with a platform that hosts small governments under a path (templates from runs 6a-8a). */
export const STATE_PLATFORM_PATHS: Readonly<Record<string, string>> = {
  WV: "https://local.wv.gov/{l}/",
  IN: "https://www.in.gov/towns/{l}/",
};

/**
 * The new step 3 addresses for one government, as `platform`-role leads (guessed addresses: the
 * page must still pass the verifier's homepage rules and the county/unique-name test).
 */
export function v3Leads(gov: DossierSubject): DossierLead[] {
  if (gov.gov_type === "county") return [];
  const l = slug(bareName(gov));
  if (l.length < 3) return [];
  const out: DossierLead[] = [];
  const stateName = STATE_NAMES[gov.state];
  if (stateName) {
    out.push({
      url: `https://${l}.${slug(stateName)}.gov/`,
      role: "platform",
      why: `v3 state .gov subdomain (${l})`,
    });
    // Maine's plantations and towns also appear as <name>.maine.gov; Colorado and Nebraska as
    // <name>.<state>.gov. The same template covers them.
  }
  // The path lists towns and cities; a township's same-named town page is another place's.
  const path = gov.gov_type === "municipal" ? STATE_PLATFORM_PATHS[gov.state] : undefined;
  if (path)
    out.push({
      url: path.replace("{l}", l),
      role: "platform",
      why: `v3 state platform path (${gov.state})`,
    });
  if (gov.gov_type === "municipal")
    for (const v of VENDOR_SUBDOMAINS)
      out.push({
        url: v.pattern.replace("{l}", l),
        role: "platform",
        why: `v3 vendor subdomain ${v.id} (${l})`,
      });
  return out;
}

/**
 * Ids of governments whose bare name is shared with no other government of their state. `all`
 * is the Census list for the states being searched, every type (a township and a city of one
 * name are two places).
 */
export function uniqueNameIds(
  all: readonly Pick<DossierSubject, "id" | "name" | "gov_type" | "state">[],
): Set<string> {
  const count = new Map<string, number>();
  const key = (g: Pick<DossierSubject, "name" | "state">) => `${g.state}|${slug(bareName(g))}`;
  for (const g of all) count.set(key(g), (count.get(key(g)) ?? 0) + 1);
  return new Set(all.filter((g) => count.get(key(g)) === 1).map((g) => g.id));
}

/** Why a model reads a government at all (draft section 2c); a closed list. */
export const ESCALATION_REASONS = [
  "shared_name_sibling",
  "page_lacks_state_or_county",
  "several_candidates",
  "parked_hacked_or_lapsed",
  "empty_or_js_page",
  "shared_host_or_renamed",
  "dissolution_hint",
] as const;
export type EscalationReason = (typeof ESCALATION_REASONS)[number];

/** Who looks at a government after the scripts. Never Sonnet; never an empty search paid to confirm. */
export type StepFourRoute =
  | { route: "settled"; url: string }
  | { route: "skip"; note: string }
  | { route: "haiku_escalation"; reasons: EscalationReason[] }
  | { route: "haiku_search"; why: string };

const SHARED_HOSTS =
  /(^|\.)(sites\.google\.com|govoffice\.com|weebly\.com|wordpress\.com|myruralwater\.com|municipalimpact\.com)$/i;
const DISSOLVED_RE = /\b(dissol|disincorporat|consolidated with|merged with)/i;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** The escalation reasons a dossier shows, by rule alone (no model). */
export function escalationReasons(d: Dossier): EscalationReason[] {
  const out = new Set<EscalationReason>();
  const answered = d.fetches.filter((f): f is DossierFetch => f.outcome === "fetched" && !!f.read);
  for (const c of d.subject.candidates)
    if (/sibling_mismatch/.test(c.reason ?? "")) out.add("shared_name_sibling");
  for (const f of answered) {
    const r = f.read!;
    if (r.placeSite) out.add("shared_name_sibling");
    if (r.verdict === "accepted" && r.namesGovernment && (!r.namesState || r.namesCounty === false))
      out.add("page_lacks_state_or_county");
    // Only an address a source lists for this government can be lapsed or hacked; a guessed
    // address that answers with someone else's page is just a wrong guess.
    const listed = f.role === "candidate" && f.source !== "guess";
    if (listed && lapsedListing(f)) out.add("parked_hacked_or_lapsed");
    if (listed && r.reasons?.some((x) => /spam|hack|parked/.test(x)))
      out.add("parked_hacked_or_lapsed");
    if (
      r.verdict === "accepted" &&
      r.namesGovernment &&
      SHARED_HOSTS.test(hostOf(f.finalUrl ?? f.url))
    )
      out.add("shared_host_or_renamed");
    // A dissolution hint is a listed address or the Wikipedia infobox site saying so, not any
    // page that names the government.
    if (
      (f.role === "candidate" || f.role === "wikipedia_site") &&
      r.namesGovernment &&
      DISSOLVED_RE.test(r.title ?? "")
    )
      out.add("dissolution_hint");
    if (f.role === "candidate" && f.source !== "guess" && r.reasons?.includes("empty_page"))
      out.add("empty_or_js_page");
    // A county page that answered and names the government: its answer may sit on a shared host.
    if (f.role === "county_page") out.add("shared_host_or_renamed");
  }
  const accepted = new Set(
    answered
      .filter((f) => f.read!.verdict === "accepted" && f.read!.namesGovernment)
      .map((f) => hostOf(f.finalUrl ?? f.url)),
  );
  if (accepted.size > 1) out.add("several_candidates");
  return ESCALATION_REASONS.filter((r) => out.has(r));
}

/** One government's route after the scripts (v3). */
export function routeStepFour(d: Dossier, s: Settlement): StepFourRoute {
  if (s.action === "website") return { route: "settled", url: s.url };
  if (s.action === "skip") return { route: "skip", note: s.note };
  const reasons = escalationReasons(d);
  // settleAll demoted a site settled for more than one government: a shared name or a shared page.
  if (/settled for more than one government/.test(s.why)) reasons.unshift("shared_name_sibling");
  if (reasons.length > 0) return { route: "haiku_escalation", reasons };
  return { route: "haiku_search", why: s.why };
}
