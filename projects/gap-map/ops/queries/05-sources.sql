-- sources — every stored source file, newest first: where it came from, its R2 key, size,
-- hash and how many rows were shaped from it. Params: none.
SELECT id, source, substr(fetched_at, 1, 16) fetched, row_count, bytes, substr(sha256, 1, 12) sha,
       r2_key, source_url
FROM source_snapshots ORDER BY fetched_at DESC LIMIT 50;
