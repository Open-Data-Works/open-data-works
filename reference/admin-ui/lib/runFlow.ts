import { runRollingPool } from "./rollingPool.js";

/** The subset of `useJobTray()`'s return value these helpers need to report progress. */
export interface JobTrayReporter {
  startJob: (id: string, label: string, total: number | null) => void;
  updateJob: (id: string, done: number, total?: number | null) => void;
  finishJob: (id: string) => void;
}

/**
 * Generalizes the shape every one of Gov Units' 7 near-identical
 * `extractXSelected` functions (plus `rescanSelected`) shared: hand a fixed,
 * already-known list to the rolling pool once, call one API function per
 * item, report into the job tray instead of a page-local `xExtracting`/
 * `xExtractProgress` state pair.
 */
export async function runFlowOverItems<T>(opts: {
  jobId: string;
  label: string;
  items: T[];
  concurrency: number;
  apiFn: (item: T) => Promise<unknown>;
  onError: (message: string) => void;
  jobTray: JobTrayReporter;
}): Promise<void> {
  const { jobId, label, items, concurrency, apiFn, onError, jobTray } = opts;
  if (items.length === 0) return;
  jobTray.startJob(jobId, label, items.length);
  let handedOut = false;
  try {
    await runRollingPool<T>({
      concurrency: Math.min(concurrency, items.length),
      fetchNextBatch: () => {
        if (handedOut) return Promise.resolve(null);
        handedOut = true;
        return Promise.resolve(items);
      },
      onItem: async (item) => {
        try {
          await apiFn(item);
        } catch (e) {
          onError(String(e));
        }
      },
      onProgress: (done) => jobTray.updateJob(jobId, done),
    });
  } finally {
    jobTray.finishJob(jobId);
  }
}

/**
 * Generalizes `scanAll`'s refill-and-dedupe sweep to any flow: repeatedly
 * pulls a page of "not yet attempted" candidates (already scoped/filtered by
 * the caller's `fetchPage`), dedupes against everything already dispatched
 * this run (a slow item hasn't written its result yet, so a naive refill
 * would re-offer it), and stops once a page comes back empty. `total` is
 * usually unknown ahead of time for this shape — pass one only if the caller
 * happens to track an exact remaining count already (e.g. sitemap's
 * `stats.scannable_remaining`).
 */
export async function runFlowSweep<T>(opts: {
  jobId: string;
  label: string;
  total?: number | null;
  concurrency: number;
  getId: (item: T) => string;
  fetchPage: () => Promise<T[]>;
  apiFn: (item: T) => Promise<unknown>;
  isCancelled?: () => boolean;
  onError: (message: string) => void;
  jobTray: JobTrayReporter;
}): Promise<void> {
  const {
    jobId,
    label,
    total,
    concurrency,
    getId,
    fetchPage,
    apiFn,
    isCancelled,
    onError,
    jobTray,
  } = opts;
  jobTray.startJob(jobId, label, total ?? null);
  const dispatched = new Set<string>();
  try {
    await runRollingPool<T>({
      concurrency,
      ...(isCancelled ? { isCancelled } : {}),
      fetchNextBatch: async () => {
        if (isCancelled?.()) return null;
        const page = await fetchPage();
        if (page.length === 0) return null;
        const fresh = page.filter((item) => !dispatched.has(getId(item)));
        fresh.forEach((item) => dispatched.add(getId(item)));
        return fresh;
      },
      onItem: async (item) => {
        try {
          await apiFn(item);
        } catch (e) {
          onError(String(e));
        }
      },
      onProgress: (done) => jobTray.updateJob(jobId, done),
    });
  } finally {
    jobTray.finishJob(jobId);
  }
}
