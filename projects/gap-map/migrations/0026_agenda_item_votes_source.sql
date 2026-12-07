-- Which item a Legistar roll call was really taken on (chief ruling 2026-12-02 23:42Z: record the
-- source item, mark mismatches, no deletion; task odw-legistar-vote-attribution). Additive change
-- to a table 0024 created. Legistar's /eventitems/{id}/votes can answer with a roll call whose
-- VoteEventItemId is another item: the vote stays on the requested item and is marked.
-- attribution vocabulary is code-owned (AGENDA_VOTE_ATTRIBUTIONS in core/src/agenda-items.ts), no
-- CHECK, as in 0024: direct (taken on this item), inherited (taken on another item of the same
-- meeting, a shared consent vote: live, as CivicClerk consent votes are), misattributed (taken on
-- an item that is not in this meeting's items: kept as evidence, skipped by every reader). NULL is
-- a CivicClerk vote or a Legistar vote not yet re-shaped, and reads as live.
ALTER TABLE agenda_item_votes ADD COLUMN source_vendor_item_id TEXT;
ALTER TABLE agenda_item_votes ADD COLUMN attribution TEXT;
