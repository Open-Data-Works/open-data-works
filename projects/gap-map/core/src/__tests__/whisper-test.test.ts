import { describe, it, expect } from "vitest";
import {
  WHISPER_MAX_SLICE_BYTES,
  WHISPER_MODEL,
  WHISPER_TEST_BUDGET_USD,
  WHISPER_USD_PER_MINUTE,
  WhisperTestError,
  parseWhisperTestRequest,
  runWhisperTest,
  runWhisperTestBytes,
  whisperCostUsd,
} from "../whisper-test.js";
import { PoliteGetter, USER_AGENT } from "../polite-get.js";
import { noSleep } from "./polite-test.js";

const good = {
  audio_url: "https://huggingface.co/datasets/x/resolve/main/a.mp3",
  byte_start: 0,
  byte_end: 999,
  duration_seconds: 60,
};

describe("parseWhisperTestRequest", () => {
  it("accepts an https slice on an allowed host", () => {
    expect(parseWhisperTestRequest(good)).toMatchObject({ byteStart: 0, byteEnd: 999 });
  });
  it.each([
    ["http", { ...good, audio_url: "http://huggingface.co/a.mp3" }],
    ["other host", { ...good, audio_url: "https://example.com/a.mp3" }],
    ["lookalike host", { ...good, audio_url: "https://evilhuggingface.co/a.mp3" }],
    ["private host", { ...good, audio_url: "https://127.0.0.1/a.mp3" }],
    ["no end", { ...good, byte_end: undefined }],
    ["end before start", { ...good, byte_start: 10, byte_end: 5 }],
    ["no duration", { ...good, duration_seconds: 0 }],
    ["duration too long", { ...good, duration_seconds: 99999 }],
    ["not an object", null],
  ])("refuses %s", (_n, body) => {
    expect(() => parseWhisperTestRequest(body)).toThrow(WhisperTestError);
  });
  it("refuses a slice over the byte cap with 413", () => {
    try {
      parseWhisperTestRequest({ ...good, byte_end: WHISPER_MAX_SLICE_BYTES });
      expect.unreachable();
    } catch (e) {
      expect((e as WhisperTestError).status).toBe(413);
    }
  });
});

describe("whisperCostUsd", () => {
  it("prices a minute at the list rate; 1 hour stays far under the budget", () => {
    expect(whisperCostUsd(60)).toBeCloseTo(WHISPER_USD_PER_MINUTE, 10);
    expect(whisperCostUsd(3600)).toBeLessThan(WHISPER_TEST_BUDGET_USD / 10);
  });
});

describe("runWhisperTest", () => {
  const audio = new Uint8Array([1, 2, 3, 4]);
  const polite = (fetchFn: unknown) =>
    new PoliteGetter(fetchFn as typeof fetch, { sleep: noSleep });
  const fetchOk = (async (u: string, init?: RequestInit) => {
    expect((init?.headers as Record<string, string>)["User-Agent"]).toBe(USER_AGENT);
    if (u.endsWith("/robots.txt")) return new Response("", { status: 404 });
    expect((init?.headers as Record<string, string>).Range).toBe("bytes=0-999");
    return new Response(audio, { status: 206 });
  }) as unknown as typeof fetch;

  it("sends base64 audio and returns text with an estimated cost", async () => {
    let sent = "";
    const ai = {
      run: async (model: string, input: { audio: string }) => {
        expect(model).toBe(WHISPER_MODEL);
        sent = input.audio;
        return { text: "hello", transcription_info: { duration: 90 } };
      },
    };
    const r = await runWhisperTest(ai, parseWhisperTestRequest(good), polite(fetchOk));
    expect(sent).toBe(btoa(String.fromCharCode(1, 2, 3, 4)));
    expect(r).toMatchObject({ text: "hello", duration_seconds: 90, bytes: 4 });
    expect(r.est_cost_usd).toBeCloseTo(whisperCostUsd(90), 10);
  });
  it("uses the caller's duration when the model reports none", async () => {
    const ai = { run: async () => ({ text: "x" }) };
    const r = await runWhisperTest(ai, parseWhisperTestRequest(good), polite(fetchOk));
    expect(r.duration_seconds).toBe(60);
  });
  it("does not fetch what robots.txt closes to us", async () => {
    const closed = async (u: string) => {
      expect(u).toMatch(/\/robots\.txt$/);
      return new Response("User-agent: *\nDisallow: /", {
        headers: { "content-type": "text/plain" },
      });
    };
    await expect(
      runWhisperTest({ run: async () => ({}) }, parseWhisperTestRequest(good), polite(closed)),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("502s when the host's robots.txt fails", async () => {
    const down = async () => new Response("", { status: 500 });
    await expect(
      runWhisperTest({ run: async () => ({}) }, parseWhisperTestRequest(good), polite(down)),
    ).rejects.toMatchObject({ status: 502 });
  });
  it("502s on a failing host or an answer without text", async () => {
    const bad = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    await expect(
      runWhisperTest({ run: async () => ({}) }, parseWhisperTestRequest(good), polite(bad)),
    ).rejects.toMatchObject({ status: 502 });
    await expect(
      runWhisperTest({ run: async () => ({}) }, parseWhisperTestRequest(good), polite(fetchOk)),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe("runWhisperTestBytes", () => {
  const ai = { run: async () => ({ text: "hi" }) };
  it("transcribes uploaded bytes with the caller's duration", async () => {
    const r = await runWhisperTestBytes(ai, new Uint8Array([1, 2]), 120);
    expect(r).toMatchObject({ text: "hi", duration_seconds: 120, bytes: 2 });
  });
  it("refuses an empty body, an oversized body and a bad duration", async () => {
    await expect(runWhisperTestBytes(ai, new Uint8Array(), 60)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      runWhisperTestBytes(ai, new Uint8Array(WHISPER_MAX_SLICE_BYTES + 1), 60),
    ).rejects.toMatchObject({ status: 413 });
    await expect(runWhisperTestBytes(ai, new Uint8Array([1]), NaN)).rejects.toMatchObject({
      status: 400,
    });
  });
});
