-- Opioid settlement money received by local governments (task odw-opioid-received-vs-spent).
-- Two new tables; no existing table or row is changed.
--
-- src_opioid_payments: one row per recipient, settlement and payment round, shaped from a state
-- publisher's file (core/src/opioid-payments.ts OPIOID_SOURCES; raw file in R2 and
-- source_snapshots). Amounts are whole cents. amount_kind says what the amount is, as the
-- publisher states it: 'paid' (the publisher says it was paid), 'computed_from_notice' (the
-- publisher's allocation share times the payment notice, for a round it marks received) or
-- 'projected' (an estimate or a future round; never money received). allocation_share is the
-- recipient's share (0-1) when the publisher gives it.
--
-- government_id is set only when the published name, read as the county, municipality or
-- township it says it is (and within recipient_county, when the publisher lists one), names
-- exactly one active government of the state; match_status says why it is NULL otherwise
-- ('ambiguous' = several governments fit, 'unmatched' = none). Names are kept as published.
CREATE TABLE src_opioid_payments (
  snapshot_id      INTEGER NOT NULL REFERENCES source_snapshots(id),
  row_no           INTEGER NOT NULL,
  state            TEXT NOT NULL,
  settlement       TEXT NOT NULL,
  round_label      TEXT NOT NULL,
  round_date       TEXT,
  recipient_name   TEXT NOT NULL,
  recipient_kind   TEXT NOT NULL CHECK (recipient_kind IN ('county', 'municipal', 'township')),
  recipient_county TEXT,
  government_id    TEXT REFERENCES governments(id),
  match_status     TEXT NOT NULL CHECK (match_status IN ('matched', 'ambiguous', 'unmatched')),
  amount_cents     INTEGER NOT NULL,
  amount_kind      TEXT NOT NULL CHECK (amount_kind IN ('paid', 'computed_from_notice', 'projected')),
  allocation_share REAL,
  PRIMARY KEY (snapshot_id, row_no)
);
CREATE INDEX idx_src_opioid_payments_government
  ON src_opioid_payments(government_id, snapshot_id);

-- src_opioid_state_payments: per state (or territory) and settlement, the national settlement
-- administrator's dashboard totals ("Payment Table by State"): beneficiaries eligible and paid,
-- total allocated and total paid, as of the dashboard's date. State level only: the dashboards
-- name no local government.
CREATE TABLE src_opioid_state_payments (
  snapshot_id            INTEGER NOT NULL REFERENCES source_snapshots(id),
  settlement             TEXT NOT NULL,
  state_name             TEXT NOT NULL,
  as_of                  TEXT NOT NULL,
  beneficiaries_eligible INTEGER NOT NULL,
  beneficiaries_paid     INTEGER NOT NULL,
  total_allocated_cents  INTEGER NOT NULL,
  total_paid_cents       INTEGER NOT NULL,
  PRIMARY KEY (snapshot_id, settlement, state_name)
);
