import { describe, expect, it, vi } from "vitest";

type Answer = { facts?: unknown[]; errors?: { kind: string; error: string }[] };
const { failingKinds } = (await import(
  new URL("../../../scripts/lib/failing-kinds.mjs", import.meta.url).href
)) as {
  failingKinds: (
    ask: (kinds: string[] | null) => Promise<Answer>,
    wait: () => Promise<void>,
  ) => Promise<{ facts: unknown[]; errors: { kind: string }[] }>;
};
const wait = () => Promise.resolve();
const err = (kind: string) => ({ kind, error: "D1_ERROR" });

describe("fact finder smoke check", () => {
  it("passes a clean run in one request", async () => {
    const ask = vi.fn(() => Promise.resolve<Answer>({ facts: [1], errors: [] }));
    expect(await failingKinds(ask, wait)).toEqual({ facts: [1], errors: [] });
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("asks again for only the failed kinds, and reports what fails twice", async () => {
    const ask = vi
      .fn<(k: string[] | null) => Promise<Answer>>()
      .mockResolvedValueOnce({ facts: [], errors: [err("a"), err("b")] })
      .mockResolvedValueOnce({ facts: [], errors: [err("b")] });
    expect((await failingKinds(ask, wait)).errors).toEqual([err("b")]);
    expect(ask).toHaveBeenLastCalledWith(["a", "b"]);
  });

  it("repeats the full run when the source lookup failed, and refuses an odd answer", async () => {
    const ask = vi
      .fn<(k: string[] | null) => Promise<Answer>>()
      .mockResolvedValueOnce({ facts: [], errors: [err("sources")] })
      .mockResolvedValueOnce({ facts: [], errors: [] });
    expect((await failingKinds(ask, wait)).errors).toEqual([]);
    expect(ask).toHaveBeenLastCalledWith(null);
    await expect(failingKinds(() => Promise.resolve({}), wait)).rejects.toThrow(/no facts/);
  });
});
