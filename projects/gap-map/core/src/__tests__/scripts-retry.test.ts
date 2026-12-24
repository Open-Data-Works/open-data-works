import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const SCRIPTS = join(__dirname, "../../../scripts");

interface RetryModule {
  isOverloaded(err: unknown): boolean;
  retryPauseMs(attempt: number, err: unknown, pauseMs?: number, random?: () => number): number;
  withRetry<T>(
    label: string,
    fn: () => Promise<T>,
    opts?: {
      tries?: number;
      pauseMs?: number;
      attemptMs?: number;
      random?: () => number;
      retryOverloaded?: boolean;
      pause?: (ms: number) => Promise<void>;
    },
  ): Promise<T>;
  busyStop(opts?: {
    waitMs?: number;
    pause?: (ms: number) => Promise<void>;
  }): <T>(label: string, fn: () => Promise<T>) => Promise<T>;
  BusyStopError: new () => Error;
  OVERLOADED_TRIES: number;
}

const load = async () =>
  (await import(pathToFileURL(join(SCRIPTS, "lib/retry.mjs")).href)) as RetryModule;

const OVERLOADED = new Error(
  'POST /admin/agenda-items/responses → 503 {"error":"the database is busy; try again shortly","error_kind":"db_overloaded"}',
);
const HICCUP = new Error('POST /x → 502 {"error":"bad gateway"}');

describe("scripts/lib/retry.mjs", () => {
  it("knows D1's overload from the api's 503, or from D1's own words", async () => {
    const r = await load();
    expect(r.isOverloaded(OVERLOADED)).toBe(true);
    expect(r.isOverloaded(new Error("D1_ERROR: D1 DB is overloaded. Too many…"))).toBe(true);
    expect(r.isOverloaded(HICCUP)).toBe(false);
  });

  it("waits between half and all of a growing pause, longer on an overload", async () => {
    const r = await load();
    // A hiccup: 5 s, 15 s, 45 s at most; never under half.
    expect(r.retryPauseMs(1, HICCUP, 5000, () => 1)).toBe(5000);
    expect(r.retryPauseMs(1, HICCUP, 5000, () => 0)).toBe(2500);
    expect(r.retryPauseMs(3, HICCUP, 5000, () => 1)).toBe(45_000);
    // An overload: from 10 s, doubling.
    expect(r.retryPauseMs(1, OVERLOADED, 5000, () => 1)).toBe(10_000);
    expect(r.retryPauseMs(1, OVERLOADED, 5000, () => 0)).toBe(5000);
    expect(r.retryPauseMs(4, OVERLOADED, 5000, () => 1)).toBe(80_000);
  });

  it("tries an overload more times than a hiccup, then gives up", async () => {
    const r = await load();
    const count = async (err: Error) => {
      let calls = 0;
      await expect(
        r.withRetry(
          "t",
          () => {
            calls++;
            return Promise.reject(err);
          },
          { pauseMs: 0, random: () => 0 },
        ),
      ).rejects.toBe(err);
      return calls;
    };
    expect(await count(HICCUP)).toBe(4);
  });

  it("returns the answer once an overloaded call lands", async () => {
    const r = await load();
    let calls = 0;
    const out = await r.withRetry(
      "t",
      () => (++calls < 2 ? Promise.reject(OVERLOADED) : Promise.resolve("ok")),
      { random: () => 0 },
    );
    expect(out).toBe("ok");
    expect(calls).toBe(2);
    expect(r.OVERLOADED_TRIES).toBeGreaterThan(4);
  }, 15_000);

  it("waits an export out without using up its tries, for a quarter of an hour at most", async () => {
    const r = await load();
    const exporting = new Error(
      'POST /x → 503 {"error":"The directory is making its daily backup.","error_kind":"db_exporting"}',
    );
    const run = async (exports: number, then: () => Promise<string>) => {
      let waited = 0;
      let calls = 0;
      const out = r
        .withRetry("t", () => (calls++ < exports ? Promise.reject(exporting) : then()), {
          random: () => 1,
          pause: (ms) => ((waited += ms), Promise.resolve()),
        })
        .catch((e: Error) => e.message);
      return { out: await out, waited, calls };
    };
    expect(await run(6, () => Promise.resolve("ok"))).toEqual({
      out: "ok",
      waited: 6 * 60_000,
      calls: 7,
    });
    // Its four tries for a hiccup are still there afterwards.
    expect((await run(6, () => Promise.reject(HICCUP))).calls).toBe(10);
    const forever = await run(1000, () => Promise.resolve("never"));
    expect(forever.out).toContain("db_exporting");
    expect(forever.waited).toBeLessThan(17 * 60_000);
    // busyStop does not count it as a busy answer.
    expect(r.isOverloaded(exporting)).toBe(false);
  });

  it("busyStop waits a minute after an overload, and stops the run at the third", async () => {
    const r = await load();
    const waits: number[] = [];
    const busy = r.busyStop({ pause: (ms) => (waits.push(ms), Promise.resolve()) });
    const answers: (Error | string)[] = [OVERLOADED, "one", OVERLOADED, "two", OVERLOADED, "three"];
    let asked = 0;
    const call = () =>
      busy("t", () =>
        r.withRetry(
          "t",
          () => {
            const a = answers[asked++]!;
            return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
          },
          { retryOverloaded: false },
        ),
      );
    expect(await call()).toBe("one");
    expect(await call()).toBe("two");
    await expect(call()).rejects.toThrow(r.BusyStopError);
    expect(waits).toEqual([60_000, 60_000]);
    expect(asked).toBe(5);
    await expect(busy("t", () => Promise.reject(HICCUP))).rejects.toThrow("502");
  });
});
