// Vendor-answer status rules for passes over a vendor API (no imports: unit-tested directly).

/**
 * What a non-200 answer from a vendor host means for a pass, or null for a 200. A 5xx is a
 * per-item failure that is recorded and passed over, unless `stopOn5xx`: then it stops the pass
 * and the item is not recorded (`noPost`), so it stays pending for the next run.
 */
export function statusFailure(status, { stopOn5xx = false } = {}) {
  if (status === 200) return null;
  const failure = `http_${status}`;
  if (status >= 500 && stopOn5xx) return { failure, fatal: true, noPost: true };
  return { failure };
}
