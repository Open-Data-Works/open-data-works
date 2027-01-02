// What a script asked other people's servers, on disk as it happens, so that a stopped run can still
// prove it. Two JSON lines a request: {n, at, host, robots} when it is made, {n, ms, status} when it is
// answered (status null: no answer). A line without its answer was under way when the run stopped.
// No path, query, page text or header: an address can carry a person's name.
//
// It only listens (Node reports every request of its fetch, whoever makes it): it asks nothing itself.
import { appendFileSync } from "node:fs";
import { subscribe } from "node:diagnostics_channel";

/** Call before the first request. Calls that carry a key, those to our own api, are left out. */
export function logRequestsTo(file) {
  const run = `${process.pid}-${Date.now()}`;
  const line = (entry) => appendFileSync(file, `${JSON.stringify(entry)}\n`);
  const open = new Map();
  let made = 0;
  subscribe("undici:request:create", ({ request }) => {
    // CONNECT opens a way through the container's own proxy: the request itself follows.
    if (request.method === "CONNECT" || /authorization/i.test(String(request.headers))) return;
    const { host, pathname } = new URL(request.path, request.origin);
    const t0 = Date.now();
    const n = `${run}-${++made}`;
    open.set(request, { n, t0 });
    line({ n, at: new Date(t0).toISOString(), host, robots: pathname === "/robots.txt" });
  });
  const answered = (request, status) => {
    const was = open.get(request);
    if (!was) return; // ours, or its answer is logged: an error can follow the headers
    open.delete(request);
    line({ n: was.n, ms: Date.now() - was.t0, status });
  };
  subscribe("undici:request:headers", ({ request, response }) =>
    answered(request, response.statusCode),
  );
  subscribe("undici:request:error", ({ request }) => answered(request, null));
}
