// What a public surface may show for an agenda item's title, as SQL. Kept apart from the rules
// (name-screen.ts, case-screen.ts) so any module can use it without an import cycle.
import {
  CASE_TITLE_WITHHELD,
  PRIVATE_TITLE_WITHHELD,
  caseBodySql,
  proceduralSql,
} from "./case-screen.js";

/** Bump with any change to the rules, so stored screens are told apart and re-run. */
export const NAME_SCREEN_VERSION = "names-v3";
/**
 * Screens a public read still accepts. An older version stays here while the backfill for a new
 * one runs, so the site never goes blank: its titles show as they were screened, with the case
 * body rule applied on top. The nightly export is stricter (nameScreenStatus counts every row not
 * at NAME_SCREEN_VERSION as pending, and it refuses while any is). Drop names-v2 once the
 * names-v3 backfill is done.
 */
export const ACCEPTED_NAME_SCREENS = ["names-v2", NAME_SCREEN_VERSION] as const;

/** What a public surface shows for a title whose screen is missing or out of date. */
export const TITLE_UNDER_REVIEW = "[title under review]";

/**
 * The title a public surface shows for an agenda_items row (alias `alias`): the screened title
 * when the row's screen is accepted, otherwise a placeholder. Fails closed: an item the loader has
 * just inserted or changed (a trigger clears its screen) is never shown raw. An item of a
 * case-hearing body is withheld here too, whatever its stored screen says (case-screen.ts). Every
 * published read of agenda_items.title goes through this.
 */
export function publicTitleSql(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error(`bad alias ${alias}`);
  const accepted = ACCEPTED_NAME_SCREENS.map((v) => `'${v}'`).join(", ");
  return `CASE WHEN ${alias}.name_screen IS NULL OR ${alias}.name_screen NOT IN (${accepted})
         THEN '${TITLE_UNDER_REVIEW}'
       WHEN ${alias}.title_public IN ('${CASE_TITLE_WITHHELD}', '${PRIVATE_TITLE_WITHHELD}')
         THEN ${alias}.title_public
       WHEN NOT ${proceduralSql(alias)} AND ${caseBodySql(alias)} THEN '${CASE_TITLE_WITHHELD}'
       ELSE COALESCE(${alias}.title_public, ${alias}.title) END`;
}

/** The item's meeting (body and title) in one text, for itemTextRule: one primary-key read. */
export function meetingNamesSql(alias: string): string {
  return `(SELECT COALESCE(cb.body, '') || ' ; ' || COALESCE(cb.title, '') FROM meetings cb
              WHERE cb.id = ${alias}.meeting_id)`;
}

/** Whether the shown title says nothing, so the item's other text must not show either. */
export function isTitleHidden(shown: unknown): boolean {
  return (
    shown === CASE_TITLE_WITHHELD ||
    shown === PRIVATE_TITLE_WITHHELD ||
    shown === TITLE_UNDER_REVIEW
  );
}
