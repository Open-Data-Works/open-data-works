import { useJobTray } from "../lib/jobTray.js";
import FloatingBar from "./FloatingBar.js";

/** One row per active job, e.g. "Meetings: 42/100". Mounted once in Layout.tsx. */
export default function ProgressTray() {
  const { jobs } = useJobTray();

  return (
    <FloatingBar visible={jobs.length > 0}>
      <div className="flex flex-col gap-2 min-w-[220px]">
        {jobs.map((job) => (
          <div key={job.id} className="flex items-center gap-3">
            <span className="text-xs text-gray-300 whitespace-nowrap">{job.label}</span>
            <div className="h-1.5 flex-1 rounded bg-gray-800 overflow-hidden min-w-16">
              <div
                className="h-full bg-blue-600"
                style={{
                  width: job.total ? `${Math.min(100, (job.done / job.total) * 100)}%` : "100%",
                }}
              />
            </div>
            <span className="text-xs tabular-nums text-gray-500 whitespace-nowrap">
              {job.done.toLocaleString()}
              {job.total ? ` / ${job.total.toLocaleString()}` : ""}
            </span>
          </div>
        ))}
      </div>
    </FloatingBar>
  );
}
