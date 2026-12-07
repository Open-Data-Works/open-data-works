import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

/**
 * App-wide registry of long-running client-driven jobs (rollingPool-backed
 * bulk actions: scan all, rescan selected, any of the 7 category extracts).
 * No SSE/WebSockets exist in this codebase — progress is entirely
 * client-computed as each request resolves, so this is just a shared place to
 * report it from, not a new push mechanism. Mounted once in Layout.tsx so a
 * job's progress survives navigating to a different page mid-run.
 */
export interface Job {
  id: string;
  label: string;
  done: number;
  /** null when the total isn't known ahead of time (e.g. "scan all remaining" keeps discovering more). */
  total: number | null;
}

interface JobTrayContextValue {
  jobs: Job[];
  startJob: (id: string, label: string, total: number | null) => void;
  updateJob: (id: string, done: number, total?: number | null) => void;
  finishJob: (id: string) => void;
}

const JobTrayContext = createContext<JobTrayContextValue | null>(null);

export function JobTrayProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<Job[]>([]);

  const startJob = useCallback((id: string, label: string, total: number | null) => {
    setJobs((prev) => [...prev.filter((j) => j.id !== id), { id, label, done: 0, total }]);
  }, []);

  const updateJob = useCallback((id: string, done: number, total?: number | null) => {
    setJobs((prev) =>
      prev.map((j) =>
        j.id === id ? { ...j, done, ...(total !== undefined ? { total } : {}) } : j,
      ),
    );
  }, []);

  const finishJob = useCallback((id: string) => {
    setJobs((prev) => prev.filter((j) => j.id !== id));
  }, []);

  const value = useMemo(
    () => ({ jobs, startJob, updateJob, finishJob }),
    [jobs, startJob, updateJob, finishJob],
  );

  return <JobTrayContext.Provider value={value}>{children}</JobTrayContext.Provider>;
}

export function useJobTray(): JobTrayContextValue {
  const ctx = useContext(JobTrayContext);
  if (!ctx) throw new Error("useJobTray must be used within a JobTrayProvider");
  return ctx;
}
