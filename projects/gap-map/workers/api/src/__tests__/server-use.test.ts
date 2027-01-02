import { describe, expect, it } from "vitest";
import { app, type Env } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const RUN = {
  runId: "aaaaaaaa-0000-4000-8000-000000000000",
  group: "aaaaaaaa-0000-4000-8000-000000000000",
  script: "a.mjs",
  servers: ["192.0.2"],
};
/** A D1 stand-in where one other run asks two servers. */
const env = {
  ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
  GAPMAP_DB: {
    prepare: () => {
      const s = {
        bind: () => s,
        run: () => Promise.resolve({ meta: { changes: 1 } }),
        first: () => Promise.resolve(null),
        all: () =>
          Promise.resolve({
            results: [{ detail: JSON.stringify({ group: "b", servers: ["192.0.2", "192.0.3"] }) }],
          }),
      };
      return s;
    },
  },
} as unknown as Env;
const post = (body: unknown, key = TEST_ADMIN_KEY) =>
  app.request(
    "/admin/server-use",
    { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(body) },
    env,
  );

describe("POST /admin/server-use", () => {
  it("requires the admin key and a run", async () => {
    expect((await post(RUN, "wrong")).status).toBe(401);
    expect((await post(null)).status).toBe(400);
    expect((await post({ ...RUN, servers: [1] })).status).toBe(400);
  });
  it("shows the runs and the cron's row, to the admin only", async () => {
    const get = (key: string) =>
      app.request("/admin/server-use", { headers: { Authorization: `Bearer ${key}` } }, env);
    expect((await get("wrong")).status).toBe(401);
    expect(await (await get(TEST_ADMIN_KEY)).json()).toMatchObject({ cron: null });
  });
  it("answers which servers the other runs ask", async () => {
    const res = await post(RUN);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ others: { "192.0.2": 1, "192.0.3": 1 } });
  });
});
