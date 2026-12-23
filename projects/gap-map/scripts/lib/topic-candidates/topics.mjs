// The candidate topics.
import energy from "./energy-siting.mjs";
import ai from "./government-ai.mjs";
import housing from "./housing-rules.mjs";
import immigration from "./immigration-enforcement.mjs";
import noBid from "./no-bid.mjs";
import settlements from "./settlements.mjs";

export const CANDIDATE_TOPICS = [housing, noBid, ai, energy, immigration, settlements];

/** Limits that hold for every topic. */
export const COMMON_LIMITS = [
  "Only governments whose meetings are on Legistar, CivicClerk or eScribe are searched, which leans to larger places. Counts are not rates, and places cannot be compared.",
  "Only the title of each agenda item is searched, not the documents behind it.",
  "An outcome is what the meeting system recorded that day. The final minutes can differ, and none recorded does not mean that nothing was decided.",
  "Passed means that the government's own governing body took what the record shows as a final vote. Hearings, first readings, referrals and votes of committees or other boards are shown as steps.",
  "Titles are shown as the government published them, names included.",
];
