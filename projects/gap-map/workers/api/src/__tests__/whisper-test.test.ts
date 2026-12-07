import { describe, it, expect } from "vitest";
import { app } from "../index.js";
import { TEST_ADMIN_KEY, TEST_ADMIN_KEY_SHA256 } from "./admin-key.js";

const base = {
  GAPMAP_DB: {} as D1Database,
  SOURCES: {} as R2Bucket,
  ADMIN_KEY_SHA256: TEST_ADMIN_KEY_SHA256,
};
const post = (body: unknown, env: object) =>
  app.request(
    "/admin/whisper-test",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    env,
  );
const good = {
  audio_url: "https://huggingface.co/datasets/x/resolve/main/a.mp3",
  byte_end: 99,
  duration_seconds: 30,
};

describe("POST /admin/whisper-test", () => {
  it("needs the admin key", async () => {
    const res = await app.request("/admin/whisper-test", { method: "POST" }, base);
    expect(res.status).toBe(401);
  });
  it("503s without the AI binding", async () => {
    expect((await post(good, base)).status).toBe(503);
  });
  it("400s a bad host before any AI call", async () => {
    const ai = { run: () => Promise.reject(new Error("must not run")) };
    const res = await post(
      { ...good, audio_url: "https://example.com/a.mp3" },
      { ...base, AI: ai },
    );
    expect(res.status).toBe(400);
  });
  it("transcribes an uploaded audio body and reports the cost", async () => {
    const ai = { run: async () => ({ text: "hello" }) };
    const res = await app.request(
      "/admin/whisper-test?duration_seconds=60",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${TEST_ADMIN_KEY}`, "Content-Type": "audio/mpeg" },
        body: new Uint8Array([1, 2, 3]),
      },
      { ...base, AI: ai },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ text: "hello", duration_seconds: 60, bytes: 3 });
  });
});
