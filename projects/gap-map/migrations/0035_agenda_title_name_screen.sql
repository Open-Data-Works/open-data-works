-- Private-name screen for agenda item titles (Desk task odw-build-name-screen; additive columns on
-- a table Lane B owns, approved by the principal for this work). Titles are copied from the
-- platforms as published and can name private individuals. core/src/name-screen.ts finds a likely
-- personal name by rules and writes the title with the name masked ("[name withheld]") to
-- title_public; `title` keeps the original (never published) and the stored raw source keeps it
-- too (.claude/rules/sources.md). name_screen is the rules version that produced title_public.
--
-- Every public read goes through publicTitleSql(): a row whose name_screen is not the current
-- version shows a placeholder, never the raw title. So the trigger below clears a row's screen
-- whenever its title changes (a loader re-read inserts NULL and changes a title in place), and the
-- idempotent backfill (POST /admin/agenda-items/name-screen) fills it in again.
ALTER TABLE agenda_items ADD COLUMN title_public TEXT;
ALTER TABLE agenda_items ADD COLUMN name_screen TEXT;

CREATE TRIGGER agenda_items_title_rescreen
AFTER UPDATE OF title ON agenda_items
WHEN NEW.title IS NOT OLD.title
BEGIN
  UPDATE agenda_items SET name_screen = NULL, title_public = NULL WHERE id = NEW.id;
END;
