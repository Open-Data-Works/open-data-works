// What a public surface may show of a government's own words, as SQL: publicTextSql is the one
// helper every public read goes through, so a takedown (takedowns.ts) always applies. Kept apart
// from the rules (name-screen.ts) so any module can use it without an import cycle.
import { SCREEN_MODE } from "./screen-mode.js";
import { withTakedownsSql } from "./takedowns.js";

/**
 * What the public files were screened with. Bump the names version with any change to the rules, so
 * stored screens are told apart and re-run.
 */
export const NAME_SCREEN_VERSION = SCREEN_MODE === "full" ? "full-v1" : "names-v4";
/**
 * Screens a public read still accepts in "names" mode. Older versions stay here while the backfill
 * for a new one runs, so the site never goes blank: a title shows as it was screened then (names-v3
 * withheld some whole; those stay withheld until their row is screened again). The nightly export
 * is stricter: nameScreenStatus counts every row not at NAME_SCREEN_VERSION as pending, and the
 * export refuses while any is. Drop the older ones once the backfill is done.
 */
export const ACCEPTED_NAME_SCREENS = ["names-v2", "names-v3", "names-v4"] as const;

/** What a public surface shows for a title whose screen is missing or out of date ("names"). */
export const TITLE_UNDER_REVIEW = "[title under review]";

/** Each table a public read shows text of, and the SQL for the meeting its takedowns are kept under. */
const MEETING_ID = {
  item: (alias: string) => `${alias}.meeting_id`,
  /** agenda_item_votes has no meeting id: the read must join agenda_items as `i`. */
  vote: () => "i.meeting_id",
  meeting: (alias: string) => `${alias}.id`,
  document: (alias: string) => `${alias}.meeting_id`,
  /** agenda_item_attachments has no meeting id: the read must join agenda_items as `i`. */
  attachment: () => "i.meeting_id",
} as const;

/**
 * `column` of the row `alias` as the public may see it. `of` says which table the alias names:
 * agenda_items, agenda_item_votes, meetings, meeting_documents or agenda_item_attachments.
 */
export function publicTextSql(
  of: keyof typeof MEETING_ID,
  alias: string,
  column:
    | "title"
    | "section"
    | "action"
    | "matter_file"
    | "outcome_raw"
    | "motion"
    | "body"
    | "label",
): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`bad alias ${alias}`);
  if (of === "item" && column === "title") return publicTitleSql(alias);
  return withTakedownsSql(MEETING_ID[of](alias), `${alias}.${column}`);
}

/**
 * The title a public surface shows for an agenda_items row (alias `alias`). "full": as published.
 * "names": the screened title when the row's screen is accepted, otherwise a placeholder, so an
 * item the loader has just inserted or changed (a trigger clears its screen) is never shown before
 * it is screened. Every published read of agenda_items.title goes through this.
 */
export function publicTitleSql(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`bad alias ${alias}`);
  const shown = (sql: string) => withTakedownsSql(MEETING_ID.item(alias), sql);
  if (SCREEN_MODE === "full") return shown(`${alias}.title`);
  const accepted = ACCEPTED_NAME_SCREENS.map((v) => `'${v}'`).join(", ");
  return shown(`CASE WHEN ${alias}.name_screen IN (${accepted})
         THEN COALESCE(${alias}.title_public, ${alias}.title)
         ELSE '${TITLE_UNDER_REVIEW}' END`);
}
