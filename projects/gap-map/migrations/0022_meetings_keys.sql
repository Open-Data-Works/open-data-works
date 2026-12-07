-- Meetings depth trial keys (ADR 0026; review of PR #221). Indexes only, on 0021's new tables
-- (Desk ruling odw-meetings-tables-approved); no table or row is changed.

-- One extraction row per meeting the page lists, per stored copy of the page. 0021's key
-- (location, version, date, agenda, minutes) left out video and body, so two video-only meetings
-- of one date collapsed into one row; and it left out the snapshot, so a re-verified page whose
-- meeting gained minutes added a second row beside the first under the same version. Each
-- snapshot's rows are now a complete extraction of that copy; readers use each location's latest
-- snapshot (meetingsIndexStatus does). Every existing row already satisfies the wider key.
DROP INDEX idx_page_meeting_extractions_key;
CREATE UNIQUE INDEX idx_page_meeting_extractions_key ON page_meeting_extractions(
  essential_location_id, extractor_version, snapshot_id, meeting_date,
  COALESCE(agenda_url, ''), COALESCE(minutes_url, ''), COALESCE(video_url, ''),
  COALESCE(body, ''));

-- One hand check per target per sample: two concurrent posts of one meeting can no longer both
-- insert (POST /admin/meetings/checks skips a target the sample already holds). Exactly one of
-- meeting_id / extraction_id is set, so COALESCE(.., 0) keeps the NULL side from making rows
-- distinct.
CREATE UNIQUE INDEX idx_meeting_checks_target ON meeting_checks(
  sample, COALESCE(meeting_id, 0), COALESCE(extraction_id, 0));
