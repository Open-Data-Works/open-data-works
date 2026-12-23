/**
 * Whisper accuracy test on Workers AI (principal's decision 2026-12-06: under $1 on 10 public
 * MeetingBank meetings). The api worker's POST /admin/whisper-test transcribes one audio slice;
 * the caller keeps the running total and stops before the budget is spent.
 */
import { PoliteGetter } from "./polite-get.js";

/** Workers AI model the test runs. */
export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";
/** Workers AI list price: 46.63 neurons per audio minute at $0.011 per 1,000 neurons. */
export const WHISPER_USD_PER_MINUTE = (46.63 * 0.011) / 1000;
/** The whole test never spends more than this (USD). */
export const WHISPER_TEST_BUDGET_USD = 1;
/** Largest audio slice one request fetches and sends (bytes). */
export const WHISPER_MAX_SLICE_BYTES = 8 * 1024 * 1024;
/** Longest slice one request may claim (seconds); bounds the cost of one call. */
export const WHISPER_MAX_SLICE_SECONDS = 20 * 60;
/** Hosts the audio may come from (exact, or a suffix starting with a dot): public research data. */
export const WHISPER_AUDIO_HOSTS = ["huggingface.co", ".huggingface.co", ".hf.co", "zenodo.org"];

export class WhisperTestError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 413 | 502 | 503,
  ) {
    super(message);
    this.name = "WhisperTestError";
  }
}

export interface WhisperTestRequest {
  audioUrl: string;
  /** Inclusive byte range of the file to send (an MP3 slice resynchronises at the next frame). */
  byteStart: number;
  byteEnd: number;
  /** Caller's duration of the slice (seconds): the spend estimate when the model reports none. */
  durationSeconds: number;
}

/** Validate a request body; throws WhisperTestError (400/413) with a message that names the fix. */
export function parseWhisperTestRequest(body: unknown): WhisperTestRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const audio = typeof b.audio_url === "string" ? b.audio_url : "";
  let url: URL;
  try {
    url = new URL(audio);
  } catch {
    throw new WhisperTestError("audio_url must be an https URL", 400);
  }
  const host = url.hostname.toLowerCase();
  const hostOk = WHISPER_AUDIO_HOSTS.some((h) =>
    h.startsWith(".") ? host.endsWith(h) : host === h,
  );
  if (url.protocol !== "https:" || !hostOk) {
    throw new WhisperTestError(
      `audio_url must be https on one of: ${WHISPER_AUDIO_HOSTS.join(", ")}`,
      400,
    );
  }
  const start = Number(b.byte_start ?? 0);
  const end = Number(b.byte_end);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
    throw new WhisperTestError("byte_start and byte_end must be integers, 0 <= start <= end", 400);
  }
  if (end - start + 1 > WHISPER_MAX_SLICE_BYTES) {
    throw new WhisperTestError(
      `slice is over ${WHISPER_MAX_SLICE_BYTES} bytes; send smaller byte ranges`,
      413,
    );
  }
  const seconds = Number(b.duration_seconds);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > WHISPER_MAX_SLICE_SECONDS) {
    throw new WhisperTestError(
      `duration_seconds must be in (0, ${WHISPER_MAX_SLICE_SECONDS}]`,
      400,
    );
  }
  return { audioUrl: url.toString(), byteStart: start, byteEnd: end, durationSeconds: seconds };
}

/** Estimated Workers AI cost of transcribing this many seconds of audio (USD). */
export function whisperCostUsd(seconds: number): number {
  return (seconds / 60) * WHISPER_USD_PER_MINUTE;
}

/** Base64 of bytes, in chunks (spreading a large array overflows the call stack). */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export interface WhisperAi {
  run(model: string, input: { audio: string }): Promise<unknown>;
}

export interface WhisperTestResult {
  model: string;
  text: string;
  duration_seconds: number;
  est_cost_usd: number;
  bytes: number;
}

/** Fetch the slice, transcribe it, and report the text with its estimated cost. */
export async function runWhisperTest(
  ai: WhisperAi,
  req: WhisperTestRequest,
  getter: PoliteGetter = new PoliteGetter(fetch),
): Promise<WhisperTestResult> {
  const got = await getter.get(req.audioUrl, {
    accept: "audio/*,*/*;q=0.5",
    timeoutMs: 60_000,
    headers: { Range: `bytes=${req.byteStart}-${req.byteEnd}` },
  });
  if ("refused" in got)
    throw got.refused === "robots_unreachable"
      ? new WhisperTestError("the host's robots.txt answered with a server error", 502)
      : new WhisperTestError(`robots.txt does not allow this address (${got.refused})`, 403);
  const { res } = got;
  if (res.status !== 206 && res.status !== 200) {
    throw new WhisperTestError(`audio host answered ${res.status}`, 502);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > WHISPER_MAX_SLICE_BYTES) {
    throw new WhisperTestError("host ignored the byte range; the whole file is too large", 413);
  }
  return transcribeBytes(ai, buf, req.durationSeconds);
}

/** Validate the duration of an uploaded slice (seconds); throws WhisperTestError 400. */
export function parseWhisperDuration(value: unknown): number {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > WHISPER_MAX_SLICE_SECONDS) {
    throw new WhisperTestError(
      `duration_seconds must be in (0, ${WHISPER_MAX_SLICE_SECONDS}]`,
      400,
    );
  }
  return seconds;
}

/**
 * Transcribe audio bytes the caller sent (research audio sits in zip files that cannot be sliced
 * by byte range). The size cap applies; the spend estimate uses the caller's duration.
 */
export async function runWhisperTestBytes(
  ai: WhisperAi,
  bytes: Uint8Array,
  durationSeconds: number,
): Promise<WhisperTestResult> {
  if (bytes.byteLength === 0) throw new WhisperTestError("empty audio body", 400);
  if (bytes.byteLength > WHISPER_MAX_SLICE_BYTES) {
    throw new WhisperTestError(`slice is over ${WHISPER_MAX_SLICE_BYTES} bytes`, 413);
  }
  return transcribeBytes(ai, bytes, parseWhisperDuration(durationSeconds));
}

async function transcribeBytes(
  ai: WhisperAi,
  buf: Uint8Array,
  durationSeconds: number,
): Promise<WhisperTestResult> {
  const out = (await ai.run(WHISPER_MODEL, { audio: bytesToBase64(buf) })) as {
    text?: unknown;
    transcription_info?: { duration?: unknown };
  };
  if (typeof out?.text !== "string") throw new WhisperTestError("model returned no text", 502);
  const reported = Number(out.transcription_info?.duration);
  const seconds =
    Number.isFinite(reported) && reported > 0
      ? Math.max(reported, durationSeconds)
      : durationSeconds;
  return {
    model: WHISPER_MODEL,
    text: out.text,
    duration_seconds: seconds,
    est_cost_usd: whisperCostUsd(seconds),
    bytes: buf.byteLength,
  };
}
