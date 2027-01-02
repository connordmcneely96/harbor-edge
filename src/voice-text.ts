// Hold to talk (runway 24): the rules for turning a short recording into words. Pure code; the route in worker.ts and the
// counter in intake.ts use it. Voice only ever returns words for a text box. It never acts: nothing here reads the words.

/** Whisper on Workers AI. $0.000513 per audio minute, checked 1 Jan 2027 at developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo. */
export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";
export const MAX_SECONDS = 60;
export const MAX_BYTES = 2 * 1024 * 1024;
export const DAILY_RECORDINGS = 60;
export const MAX_WORDS_CHARS = 8000;

/** One plain line for each way it can stop. Each is its own answer: never turn one into another. */
export const LINES = {
  tooBig: "That recording is too long. Keep it under a minute.",
  limit: "You have used today's 60 recordings. Type it, or try again tomorrow.",
  silence: "Heard nothing. Hold the button and speak.",
  unreadable: "Could not turn that into words. Try again, or type it.",
  busy: "Voice is not answering right now. Type it, or try again in a minute.",
} as const;

/** The day a recording counts against, in UTC. A recording at 23:59:59.999 and one a millisecond later are on different days. */
export const dayOf = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** Is this recording's size allowed? null = the size is not known (no length sent). Empty is not a recording. */
export function sizeCheck(bytes: number | null): "ok" | "empty" | "too-big" | "unknown" {
  if (bytes === null || !Number.isFinite(bytes)) return "unknown";
  if (bytes <= 0) return "empty";
  return bytes > MAX_BYTES ? "too-big" : "ok";
}

/** Whether one more recording fits today, given how many were already counted. An unreadable count is not "none": it refuses. */
export function fits(used: number | null, limit = DAILY_RECORDINGS): boolean {
  return typeof used === "number" && Number.isInteger(used) && used >= 0 && used < limit;
}

/** Bytes as base64, in chunks (Whisper takes the audio as a string). */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export type Heard = { kind: "words"; text: string } | { kind: "silence" } | { kind: "unreadable" };

/**
 * What Whisper sent back, as one of three different answers. No text field at all is "unreadable"; a text field that is
 * empty or only spaces is "silence". Control characters go; the words are otherwise left exactly as said.
 */
export function heard(out: unknown): Heard {
  const o = out && typeof out === "object" ? (out as { text?: unknown; transcription_info?: { text?: unknown } }) : null;
  const raw = typeof o?.text === "string" ? o.text : typeof o?.transcription_info?.text === "string" ? o.transcription_info.text : null;
  if (raw === null) return { kind: "unreadable" };
  const text = [...raw].map((c) => { const n = c.codePointAt(0)!; return n < 32 || n === 127 || n === 0x2028 || n === 0x2029 ? " " : c; }).join("").replace(/[ \t]+/g, " ").trim().slice(0, MAX_WORDS_CHARS);
  return text ? { kind: "words", text } : { kind: "silence" };
}

/** Put new words after the ones already in the box. Nothing already typed is touched or dropped. */
export function addWords(have: string, words: string): string {
  const w = words.trim();
  if (!w) return have;
  if (!have.trim()) return have + w;
  return have + (/\s$/.test(have) ? "" : " ") + w;
}

/** The SQL a Durable Object gives (only what is used here). */
type Sql = { exec(q: string, ...bind: unknown[]): { toArray(): Record<string, unknown>[] } };

/**
 * Count one recording for a person on a day, unless they are at the limit. Returns the count after this one, or null when refused.
 * A Durable Object runs one call at a time, so two recordings at once cannot both take the last place. The table holds a count
 * only: never the sound, never the words.
 */
export function takeSlot(sql: Sql, memberId: string, day: string, limit = DAILY_RECORDINGS): number | null {
  sql.exec("CREATE TABLE IF NOT EXISTS talk (member TEXT, day TEXT, n INTEGER, PRIMARY KEY (member, day))");
  sql.exec("DELETE FROM talk WHERE day < ?", day);
  const n = Number(sql.exec("SELECT n FROM talk WHERE member = ? AND day = ?", memberId, day).toArray()[0]?.n ?? 0);
  if (!Number.isInteger(n) || n >= limit) return null;
  sql.exec("INSERT INTO talk (member, day, n) VALUES (?, ?, 1) ON CONFLICT(member, day) DO UPDATE SET n = n + 1", memberId, day);
  return n + 1;
}
