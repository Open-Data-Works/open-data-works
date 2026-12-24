// Agenda item titles by id, as the nightly public files publish them: the same gate
// (agendaItemPublishableSql) and the same title (publicTitleSql). The topic pages use it to show a
// name that the public git repository may not hold (docs/research/trackers).
import { agendaItemPublishableSql } from "./agenda-crosscheck.js";
import { publicTitleSql } from "./public-title.js";

/** Ids one request may ask for. */
export const AGENDA_TITLES_MAX = 100;

/** The ids of "?ids=1,2,3", or null when the list is empty, too long or not whole numbers. */
export function parseTitleIds(raw: string | undefined): number[] | null {
  const parts = (raw ?? "").split(",");
  if (parts.length > AGENDA_TITLES_MAX || !parts.every((p) => /^[1-9]\d{0,11}$/.test(p)))
    return null;
  return [...new Set(parts.map(Number))];
}

/** Published titles by item id; an item that is not public is left out. Primary-key reads. */
export async function publishedTitles(
  db: D1Database,
  ids: readonly number[],
): Promise<Record<string, string>> {
  const { results } = await db
    .prepare(
      `SELECT i.id, ${publicTitleSql("i")} AS title
       FROM json_each(?1) j JOIN agenda_items i ON i.id = j.value
       WHERE ${agendaItemPublishableSql("i")}
       LIMIT ${AGENDA_TITLES_MAX}`,
    )
    .bind(JSON.stringify(ids))
    .all<{ id: number; title: string }>();
  return Object.fromEntries(results.map((r) => [String(r.id), r.title]));
}
