-- Agenda items: what a meeting takes up and decides (Desk ruling odw-agenda-finance-tables-approved,
-- 2026-12-02: additive new tables only; research note odw-depth-meeting-topics). Lane B's range
-- (0020-0029). Three new tables beside the meetings index; no existing table changes.
-- Read from the API platforms only (Legistar EventItems + votes, CivicClerk /v1/Meetings/{agendaId},
-- eScribe agenda pages) by scripts/agenda-items-load.mjs; every row points at the raw response it
-- came from (snapshot_id -> source_snapshots, .claude/rules/sources.md). Metadata and links only:
-- no item text beyond the title, no document text. Vocabularies are code-owned in
-- core/src/agenda-items.ts (AGENDA_ITEM_TYPES, AGENDA_ITEM_TOPICS, AGENDA_ITEM_OUTCOMES,
-- AGENDA_VOTE_VALUES), no CHECKs, as in 0020.

-- One row per agenda item that a platform numbers or links to a matter (legislative file).
-- Headers, notices, bullets and signature lines are not stored. Re-reading a meeting updates its
-- items in place and moves snapshot_id to the response the current values came from.
CREATE TABLE agenda_items (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id         INTEGER NOT NULL REFERENCES meetings(id),
  government_id      TEXT NOT NULL REFERENCES governments(id),
  platform           TEXT NOT NULL,   -- legistar | civicclerk | escribe
  vendor_item_id     TEXT NOT NULL,   -- EventItemId, agenda object item id, eScribe item id
  item_number        TEXT,            -- as the agenda prints it ("2.13", "F.1", "2026-2825")
  sequence           INTEGER,         -- order on the agenda, when the platform gives one
  section            TEXT,            -- the heading the item sits under ("CONSENT CALENDAR")
  title              TEXT NOT NULL,
  matter_id          TEXT,            -- the platform's legislative file id (Legistar MatterId)
  matter_file        TEXT,            -- its file number ("26-937", "Ord. 1.679")
  matter_type        TEXT,            -- as the platform names it ("Resolution", "Consent Agenda")
  matter_status      TEXT,
  action             TEXT,            -- the recorded action ("approve the first reading")
  outcome            TEXT,            -- passed | failed | other; NULL = nothing recorded yet
  outcome_raw        TEXT,            -- the platform's own value ("Pass", "passFail=1")
  item_type          TEXT,            -- what the item does (AGENDA_ITEM_TYPES)
  item_type_source   TEXT,            -- matter_type | rules-v1 | ...
  topic              TEXT,            -- subject bucket (AGENDA_ITEM_TOPICS)
  topic_tag_source   TEXT,            -- rules-v1 | ...; not published: better taggers replace it
  snapshot_id        INTEGER NOT NULL REFERENCES source_snapshots(id),
  first_seen_at      TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  UNIQUE (meeting_id, vendor_item_id)
);
CREATE INDEX idx_agenda_items_gov ON agenda_items(government_id, meeting_id);
CREATE INDEX idx_agenda_items_topic ON agenda_items(topic, item_type);
CREATE INDEX idx_agenda_items_matter ON agenda_items(platform, matter_id);

-- Per-member votes where the platform records them: Legistar's /eventitems/{id}/votes (one roll
-- call, motion_seq 0) and CivicClerk's minutes motions (yes/no/abstain names, one set per motion).
CREATE TABLE agenda_item_votes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  agenda_item_id  INTEGER NOT NULL REFERENCES agenda_items(id),
  motion_seq      INTEGER NOT NULL DEFAULT 0, -- which motion on the item (0 = the item's vote)
  motion          TEXT,            -- the motion's wording when the platform gives it
  person_name     TEXT NOT NULL,
  vote            TEXT NOT NULL,   -- yes | no | abstain | absent | recused | other
  vote_raw        TEXT,            -- the platform's own value ("Aye", "Yea", "AYES")
  snapshot_id     INTEGER NOT NULL REFERENCES source_snapshots(id),
  updated_at      TEXT NOT NULL,
  UNIQUE (agenda_item_id, motion_seq, person_name)
);

-- Files a platform attaches to an item (staff reports, ordinances, maps). Links only. url is NULL
-- where the platform gives no lasting public link (CivicClerk serves item files through signed
-- links that expire within a day; the name and id are kept so the file can be found again).
CREATE TABLE agenda_item_attachments (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  agenda_item_id        INTEGER NOT NULL REFERENCES agenda_items(id),
  vendor_attachment_id  TEXT NOT NULL,
  label                 TEXT,
  url                   TEXT,
  snapshot_id           INTEGER NOT NULL REFERENCES source_snapshots(id),
  updated_at            TEXT NOT NULL,
  UNIQUE (agenda_item_id, vendor_attachment_id)
);
