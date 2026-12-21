// How many governments the dossier script works at once. The polite fetcher still makes one
// request at a time per host, 2 s apart, so more governments in flight changes only how many
// different hosts are waited on together. A 20-government standard-search pilot (2026-12-21) took
// 72 s per government at 1 and 16 s at 8, with the same fetches and the same settlements.
export const STANDARD_CONCURRENCY = 8;

/** The --concurrency default: 8 for the standard search (a long run), 1 for the plain pre-pass. */
export function defaultConcurrency(standard) {
  return standard ? STANDARD_CONCURRENCY : 1;
}
