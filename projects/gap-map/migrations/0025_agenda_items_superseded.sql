-- Agenda items a later read no longer lists (chief's decision 2026-12-02, within Desk ruling
-- odw-agenda-finance-tables-approved: additive change to a table that ruling created). Rows are
-- never deleted: a successful re-read of a meeting marks the items it no longer lists (a heading a
-- fixed parser now drops, an item the platform removed), and every reader skips marked rows. An item
-- listed again is unmarked. Vocabulary of superseded_reason is code-owned
-- (AGENDA_SUPERSEDED_REASONS in core/src/agenda-items.ts), no CHECK, as in 0024.
ALTER TABLE agenda_items ADD COLUMN superseded_at TEXT;
ALTER TABLE agenda_items ADD COLUMN superseded_reason TEXT;
-- The snapshot of the read that no longer listed the item: the evidence for the mark.
ALTER TABLE agenda_items ADD COLUMN superseded_snapshot_id INTEGER REFERENCES source_snapshots(id);
CREATE INDEX idx_agenda_items_superseded ON agenda_items(meeting_id, superseded_at);
