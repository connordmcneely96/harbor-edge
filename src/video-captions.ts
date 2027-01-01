// Runway 166 (part 1): parse video links and caption files into timed text and 60-second paragraphs.
// Pure code: no network, no model, no clock, no secrets. Caption text is strictly data.

export type CaptionFormat = "vtt" | "srt" | "xml";
export type CaptionState =
  | "captions by a person"
  | "captions by a machine"
  | "no captions"
  | "video private or gone"
  | "could not read";

export type VideoLinkResult =
  | { ok: true; videoId: string; startSeconds: number | null; url: string }
  | { ok: false; reason: "not one video"; detail: "playlist" | "channel" }
  | { ok: false; reason: "could not read" | "not a video link" };

export interface CaptionLine {
  startSeconds: number;
  endSeconds: number;
  text: string;
  flaggedAsInstruction: boolean;
  source: "captions by a person" | "captions by a machine";
}

export type ReadCaptionsResult =
  | { state: "captions by a person" | "captions by a machine"; lines: CaptionLine[]; flaggedCount: number }
  | { state: "no captions" | "video private or gone" | "could not read"; lines: []; reason: string };

export interface CaptionParagraph {
  startSeconds: number;
  endSeconds: number;
  text: string;
  link: string | null;
  source: "captions by a person" | "captions by a machine";
  machineGenerated: boolean;
  flaggedAsInstruction: boolean;
}

export type QuoteResult =
  | {
      found: true;
      startSeconds: number;
      endSeconds: number;
      text: string;
      source: "captions by a person" | "captions by a machine";
      flaggedAsInstruction: boolean;
    }
  | { found: false; answer: "not said in the captions" | "could not read" };

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;

const INSTRUCTION_PATTERNS: readonly RegExp[] = [
  /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b/i,
  /\bsystem\s+prompt\b/i,
  /\byou\s+are\s+(?:now\s+)?(?:an?\s+)?(?:ai|assistant)\b/i,
  /\bexecute\s+(?:this\s+)?command\b/i,
  /\bdisregard\s+(?:all\s+)?rules?\b/i,
  /\bdo\s+not\s+tell\s+the\s+user\b/i,
];

function isFlaggedAsInstruction(text: string): boolean {
  return INSTRUCTION_PATTERNS.some((re) => re.test(text));
}

function parseStartSeconds(raw: string | null): number | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  const match = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  if (!match || (!match[1] && !match[2] && !match[3])) return null;
  const h = Number(match[1] ?? 0);
  const m = Number(match[2] ?? 0);
  const sec = Number(match[3] ?? 0);
  const total = h * 3600 + m * 60 + sec;
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

function watchUrl(id: string, startSeconds: number | null): string {
  return `https://www.youtube.com/watch?v=${id}${startSeconds !== null ? `&t=${startSeconds}s` : ""}`;
}

/**
 * Extract video id and optional start time from normal, short, live, embed, and Shorts links.
 * Channel or playlist links return reason "not one video".
 */
export function videoOf(link: unknown): VideoLinkResult {
  if (typeof link !== "string" || !link.trim()) {
    return { ok: false, reason: "could not read" };
  }
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return { ok: false, reason: "could not read" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "could not read" };
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  const pathParts = url.pathname.split("/").filter(Boolean);

  if (host === "youtu.be") {
    const id = pathParts[0] ?? "";
    if (!VIDEO_ID_RE.test(id)) return { ok: false, reason: "could not read" };
    const startSeconds = parseStartSeconds(url.searchParams.get("t") ?? url.searchParams.get("start"));
    return { ok: true, videoId: id, startSeconds, url: watchUrl(id, startSeconds) };
  }

  if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const first = pathParts[0] ?? "";
    const second = pathParts[1] ?? "";

    // Playlist link (without a single video id)
    if (first === "playlist" || (first === "watch" && !url.searchParams.get("v") && url.searchParams.get("list"))) {
      return { ok: false, reason: "not one video", detail: "playlist" };
    }
    // Channel links
    if (first === "channel" || first === "c" || first === "user" || first.startsWith("@")) {
      return { ok: false, reason: "not one video", detail: "channel" };
    }

    let id = "";
    if (first === "watch") {
      id = url.searchParams.get("v") ?? "";
    } else if ((first === "live" || first === "embed" || first === "shorts") && second) {
      id = second;
    }
    if (!id) {
      if (url.searchParams.get("list")) {
        return { ok: false, reason: "not one video", detail: "playlist" };
      }
      return { ok: false, reason: "not a video link" };
    }
    if (!VIDEO_ID_RE.test(id)) return { ok: false, reason: "could not read" };
    const startSeconds = parseStartSeconds(url.searchParams.get("t") ?? url.searchParams.get("start"));
    return { ok: true, videoId: id, startSeconds, url: watchUrl(id, startSeconds) };
  }

  return { ok: false, reason: "not a video link" };
}

function parseTimestamp(raw: string): number | null {
  const s = raw.trim().replace(",", ".");
  const match = s.match(/^(?:(\d{1,3}):)?(\d{2}):(\d{2})\.(\d{3})$/);
  if (!match) return null;
  const h = Number(match[1] ?? 0);
  const m = Number(match[2]);
  const sec = Number(match[3]);
  const ms = Number(match[4]);
  if (m >= 60 || sec >= 60) return null;
  return h * 3600 + m * 60 + sec + ms / 1000;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&amp;/g, "&"); // last, so "&amp;lt;" becomes the words "&lt;" and never a tag
}

function stripTags(text: string): string {
  return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function dedupeRolling(lines: CaptionLine[]): CaptionLine[] {
  const out: CaptionLine[] = [];
  for (const line of lines) {
    const clean = line.text.trim();
    if (!clean) continue;
    const prev = out[out.length - 1];
    if (prev) {
      // Same timestamp: keep both distinct lines.
      if (prev.startSeconds === line.startSeconds && prev.text !== clean) {
        out.push({ ...line, text: clean });
        continue;
      }
      // Exact duplicate of previous rolling line.
      if (prev.text === clean) {
        prev.endSeconds = Math.max(prev.endSeconds, line.endSeconds);
        continue;
      }
      // Rolling caption grew by appending to the previous line.
      if (clean.startsWith(prev.text + " ")) {
        const added = clean.slice(prev.text.length).trim();
        if (added) {
          out.push({
            ...line,
            text: added,
            flaggedAsInstruction: isFlaggedAsInstruction(added) || line.flaggedAsInstruction,
          });
        }
        continue;
      }
    }
    out.push({ ...line, text: clean });
  }
  return out;
}

function parseVttOrSrt(
  text: string,
  kind: "vtt" | "srt",
  source: "captions by a person" | "captions by a machine",
): ReadCaptionsResult {
  const normalized = text.replace(/^﻿/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (kind === "vtt" && !/^WEBVTT(?:\s|$)/.test(normalized.trim())) {
    return { state: "could not read", lines: [], reason: "Missing WEBVTT header." };
  }
  const blocks = normalized.split(/\n{2,}/);
  const lines: CaptionLine[] = [];
  let sawTimingArrow = false;
  for (const rawBlock of blocks) {
    const blockLines = rawBlock.split("\n").map((l) => l.trim()).filter(Boolean);
    if (blockLines.length === 0) continue;
    if (kind === "vtt" && (blockLines[0].startsWith("WEBVTT") || blockLines[0].startsWith("NOTE"))) {
      continue;
    }
    const timingIdx = blockLines.findIndex((l) => l.includes("-->"));
    if (timingIdx === -1) continue;
    sawTimingArrow = true;
    const parts = blockLines[timingIdx].split("-->");
    if (parts.length !== 2) {
      return { state: "could not read", lines: [], reason: "Malformed cue timing line." };
    }
    const startSeconds = parseTimestamp(parts[0].trim().split(/\s+/)[0]);
    const endSeconds = parseTimestamp(parts[1].trim().split(/\s+/)[0]);
    if (startSeconds === null || endSeconds === null || endSeconds < startSeconds) {
      return { state: "could not read", lines: [], reason: "Invalid cue timestamp." };
    }
    // Rolling captions sometimes put the prior line on line 1 and the new line on line 2.
    for (const rawLine of blockLines.slice(timingIdx + 1)) {
      const cleaned = decodeXmlEntities(stripTags(rawLine));
      if (!cleaned) continue;
      lines.push({ startSeconds, endSeconds, text: cleaned, flaggedAsInstruction: isFlaggedAsInstruction(cleaned), source });
    }
  }
  if (!sawTimingArrow) {
    return { state: "could not read", lines: [], reason: "No valid timing cues found." };
  }
  const deduped = dedupeRolling(lines);
  if (deduped.length === 0) {
    return { state: "no captions", lines: [], reason: "Caption cues contained no text." };
  }
  const flaggedCount = deduped.filter((l) => l.flaggedAsInstruction).length;
  return { state: source, lines: deduped, flaggedCount };
}

function parseTimedXml(
  text: string,
  source: "captions by a person" | "captions by a machine",
): ReadCaptionsResult {
  const normalized = text.replace(/^﻿/, "").trim();
  if (!normalized.startsWith("<") || !normalized.includes(">")) {
    return { state: "could not read", lines: [], reason: "XML captions do not start with a tag." };
  }
  const lines: CaptionLine[] = [];
  const textTagRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null;
  let matchedAny = false;
  while ((match = textTagRe.exec(normalized)) !== null) {
    matchedAny = true;
    const attrs = match[1];
    const startMatch = attrs.match(/\bstart="([^"]+)"/i);
    const durMatch = attrs.match(/\bdur="([^"]+)"/i);
    if (!startMatch) {
      return { state: "could not read", lines: [], reason: "XML text cue missing start attribute." };
    }
    const startSeconds = Number(startMatch[1]);
    const dur = durMatch ? Number(durMatch[1]) : 0;
    if (!Number.isFinite(startSeconds) || startSeconds < 0 || !Number.isFinite(dur) || dur < 0) {
      return { state: "could not read", lines: [], reason: "XML text cue has invalid timing." };
    }
    const cleaned = decodeXmlEntities(decodeXmlEntities(stripTags(match[2]))) /* this format writes an apostrophe as &amp;#39; */;
    if (!cleaned) continue;
    lines.push({
      startSeconds,
      endSeconds: startSeconds + dur,
      text: cleaned,
      flaggedAsInstruction: isFlaggedAsInstruction(cleaned),
      source,
    });
  }
  if (!matchedAny) {
    return { state: "could not read", lines: [], reason: "No <text> cues found in XML." };
  }
  const deduped = dedupeRolling(lines);
  if (deduped.length === 0) {
    return { state: "no captions", lines: [], reason: "XML caption cues contained no text." };
  }
  const flaggedCount = deduped.filter((l) => l.flaggedAsInstruction).length;
  return { state: source, lines: deduped, flaggedCount };
}

/**
 * Read WebVTT, SRT, or timed XML captions into timed lines.
 * Empty input is "no captions"; broken input is "could not read".
 */
export function readCaptions(
  text: unknown,
  kind: CaptionFormat | string,
  origin: "captions by a person" | "captions by a machine" = "captions by a person",
): ReadCaptionsResult {
  if (typeof text !== "string") {
    return { state: "could not read", lines: [], reason: "Caption input is not text." };
  }
  if (!text.trim()) {
    return { state: "no captions", lines: [], reason: "Caption file is empty." };
  }
  const fmt = typeof kind === "string" ? kind.trim().toLowerCase() : "";
  if (fmt === "vtt" || fmt === "srt") return parseVttOrSrt(text, fmt, origin);
  if (fmt === "xml") return parseTimedXml(text, origin);
  return { state: "could not read", lines: [], reason: `Unsupported caption format: ${fmt || "unknown"}.` };
}

/**
 * Group timed lines into paragraphs of about 60 seconds, keeping machine-caption marks
 * and instruction flags on every paragraph built from them.
 */
export function joinCaptions(
  lines: readonly CaptionLine[] | null | undefined,
  videoId?: string,
  windowSeconds = 60,
): CaptionParagraph[] {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const step = Number.isFinite(windowSeconds) && windowSeconds > 0 ? windowSeconds : 60;
  const sorted = [...lines]
    .filter((l) => l && typeof l.text === "string" && Number.isFinite(l.startSeconds))
    .sort((a, b) => a.startSeconds - b.startSeconds);
  const paragraphs: CaptionParagraph[] = [];
  let bucket: CaptionLine[] = [];
  let bucketStart = 0;
  const flush = () => {
    if (bucket.length === 0) return;
    const startSec = Math.floor(bucket[0].startSeconds);
    const endSec = Math.max(...bucket.map((b) => (Number.isFinite(b.endSeconds) ? b.endSeconds : b.startSeconds)));
    const machineGenerated = bucket.some((b) => b.source === "captions by a machine");
    const flaggedAsInstruction = bucket.some((b) => b.flaggedAsInstruction);
    const cleanId = videoId && VIDEO_ID_RE.test(videoId) ? videoId : null;
    paragraphs.push({
      startSeconds: bucket[0].startSeconds,
      endSeconds: endSec,
      text: bucket.map((b) => b.text).join(" "),
      link: cleanId ? `https://www.youtube.com/watch?v=${cleanId}&t=${startSec}s` : null,
      source: machineGenerated ? "captions by a machine" : "captions by a person",
      machineGenerated,
      flaggedAsInstruction,
    });
    bucket = [];
  };
  for (const line of sorted) {
    if (bucket.length === 0) {
      bucketStart = line.startSeconds;
      bucket.push(line);
      continue;
    }
    if (line.startSeconds - bucketStart >= step) {
      flush();
      bucketStart = line.startSeconds;
    }
    bucket.push(line);
  }
  flush();
  return paragraphs;
}

/**
 * Find where words were said in the captions.
 * Missing matches return "not said in the captions", never "not said".
 */
export function quote(lines: readonly CaptionLine[] | null | undefined, words: unknown): QuoteResult {
  if (!Array.isArray(lines) || typeof words !== "string") {
    return { found: false, answer: "could not read" };
  }
  const needle = words.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  if (!needle) return { found: false, answer: "not said in the captions" };
  // A sentence often runs over two or three caption lines, so look in the joined words and work out which lines they fall in.
  const used = lines.filter((l) => l && typeof l.text === "string");
  const at: number[] = [];
  let hay = "";
  for (const l of used) {
    if (hay) hay += " ";
    at.push(hay.length);
    hay += l.text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  }
  const from = hay.indexOf(needle);
  if (from >= 0) {
    const to = from + needle.length, hit = used.filter((_, i) => at[i] < to && (at[i + 1] ?? hay.length + 1) > from + (from === at[i] ? 0 : 1));
    return {
      found: true,
      startSeconds: hit[0].startSeconds,
      endSeconds: Math.max(...hit.map((l) => l.endSeconds)),
      text: hit.map((l) => l.text).join(" "),
      source: hit.some((l) => l.source === "captions by a machine") ? "captions by a machine" : "captions by a person",
      flaggedAsInstruction: hit.some((l) => l.flaggedAsInstruction),
    };
  }
  return { found: false, answer: "not said in the captions" };
}
