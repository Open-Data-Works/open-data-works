-- Two Census fields 0001 left out, added before the first load (the table is empty):
--   census_gid — Census's 14-digit government identifier (CENSUS_ID_GIDID), the key other
--                Census products use alongside the 6-digit PID6 we use as governments.id.
--   is_active  — Census IS_ACTIVE flag (96 of 38,736 general-purpose units are 'N' in the
--                2022 file). Inactive units stay in the table for provenance; coverage
--                denominators filter on is_active = 1.
ALTER TABLE governments ADD COLUMN census_gid TEXT;
ALTER TABLE governments ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
