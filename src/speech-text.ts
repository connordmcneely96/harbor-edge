// Runway 172 (part 1): turn message text into plain spoken sentences without marks, links, or stage directions.
// Pure code: no network, no model, no clock, no secrets.

/** Short, fixed list of stage directions removed from spoken text. */
export const STAGE_DIRECTIONS: readonly string[] = Object.freeze([
  "pause",
  "beat",
  "silence",
  "laughs",
  "laughing",
  "chuckles",
  "sighs",
  "sighing",
  "whispers",
  "whispering",
  "coughs",
  "clears throat",
  "gasp",
  "gasps",
  "snorts",
  "groans",
  "yawns",
  "crying",
  "sobs",
  "cheering",
  "applause",
  "music",
  "scoffs",
]);

const DIRECTION_SET = new Set(STAGE_DIRECTIONS);

const FENCED_CODE_RE = /`{3}[\s\S]*?`{3}/g;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const MD_LINK_RE = /\[([^\]]*)\]\(([^)\s]+)\)/g;
const BARE_URL_RE = /https?:\/\/[^\s<>()]+/gi;
const HARBOR_REF_RE = /(?:#(?:member|space):[0-9A-HJKMNP-TV-Z]{26}|#here|#rowboat)/g;
const ULID_ID_RE = /\b(?:01[0-9A-HJKMNP-TV-Z]{24}|H-[0-9A-HJKMNP-TV-Z]{6})\b/g;
const EMOJI_RE = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D]/gu;
const COMMIT_HASH_RE = /\b(?=[a-f0-9]*[a-f])(?=[a-f0-9]*[0-9])[a-f0-9]{7,40}\b/gi;
const ISSUE_NUM_RE = /(?<![\w/])#(\d+)\b/g;
const RATIO_RE = /\b(\d+)\s*\/\s*(\d+)\b/g;
const TIME_24_RE = /\b([01]?\d|2[0-3]):([0-5]\d)\b/g;
const BRACKET_RE = /\[([^[\]]+)\]|\(([^()]+)\)/g;
const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "e.g", "i.e"]);

function isDirection(inner: string): boolean {
  const norm = inner.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  // "[long pause]" and "[pause 2 seconds]" are directions too. "(two of three passed)" is not.
  return DIRECTION_SET.has(norm.replace(/^(?:long|short|brief|soft|softly|quiet|nervous) /, "").replace(/ (?:for )?\d+(?:\.\d+)? ?(?:s|sec|secs|seconds?)$/, ""));
}

function hostOf(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return u.hostname.toLowerCase().replace(/^www\./, "") || "that site";
  } catch {
    return "that site";
  }
}

function formatTimeForSpeech(hoursStr: string, minutesStr: string): string {
  const h = Number(hoursStr);
  const m = Number(minutesStr);
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const minPart = m === 0 ? "o'clock" : m < 10 ? `oh ${m}` : `${m}`;
  return `${h12} ${minPart} ${suffix}`;
}

/**
 * Convert text into plain spoken sentences.
 * Never drops warnings, "not", or numbers. When unsure about bracket content, keeps the words.
 */
export function forSpeech(text: unknown): string {
  if (typeof text !== "string") return "";
  if (!text.trim()) return "";

  let out = text.normalize("NFKC").replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  // 1. Replace fenced code blocks with a spoken notice.
  out = out.replace(FENCED_CODE_RE, " there is code in the message. ");

  // 2. Replace Markdown links (including Harbor mention/space links).
  out = out.replace(MD_LINK_RE, (_, label: string, href: string) => {
    const cleanLabel = label.replace(/^[@#]/, "").trim();
    if (href.startsWith("#member:") || href.startsWith("#space:") || href === "#here" || href === "#rowboat") {
      return cleanLabel ? ` ${cleanLabel} ` : " ";
    }
    if (cleanLabel) return ` ${cleanLabel} `;
    return ` a link to ${hostOf(href)} `;
  });

  // 3. Remove bare Harbor refs and ULID card ids.
  out = out.replace(HARBOR_REF_RE, " ");
  out = out.replace(ULID_ID_RE, " ");

  // 4. Replace bare URLs with "a link to <host>".
  out = out.replace(BARE_URL_RE, (raw) => {
    const trailing = raw.match(/[.,;:!?]+$/)?.[0] ?? "";
    const urlPart = trailing ? raw.slice(0, -trailing.length) : raw;
    return ` a link to ${hostOf(urlPart)}${trailing} `;
  });

  // 5. Remove inline code backticks while preserving the words inside.
  out = out.replace(INLINE_CODE_RE, (_, code: string) => ` ${code} `);

  // 6. Remove known stage directions; keep real content inside brackets as words.
  out = out.replace(BRACKET_RE, (_, square: string | undefined, round: string | undefined) => {
    const inner = (square ?? round ?? "").trim();
    if (!inner) return " ";
    if (isDirection(inner)) return " ";
    return ` ${inner} `;
  });

  // 7. Remove emoji so adjacent words keep a single space.
  out = out.replace(EMOJI_RE, " ");

  // 8. Strip Markdown block/inline marks.
  out = out
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/^[ \t]*[-*+][ \t]+/gm, "")
    .replace(/(\*\*|__|~~)/g, "")
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,!?;:]|$)/g, "$1$2")
    .replace(/(^|\s)_([^_\n]+)_(?=\s|[.,!?;:]|$)/g, "$1$2");

  // A table is read cell by cell; its ruler line says nothing.
  out = out.replace(/^[ \t]*\|?[ \t:|-]*-{3,}[ \t:|-]*$/gm, " ").replace(/^[ \t]*\|/gm, "").replace(/\|[ \t]*$/gm, ".").replace(/[ \t]*\|[ \t]*/g, ", ");

  // 9. Speak hashes, issue numbers, ratios, and 24-hour times naturally.
  out = out.replace(COMMIT_HASH_RE, "a commit");
  out = out.replace(ISSUE_NUM_RE, "number $1");
  out = out.replace(RATIO_RE, "$1 of $2");
  out = out.replace(TIME_24_RE, (_, h: string, m: string) => formatTimeForSpeech(h, m));

  // 10. Collapse whitespace and fix spacing before punctuation.
  out = out
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\.\s*\./g, ".")
    .trim();

  return out;
}

/**
 * Report anything left in text that a voice would still stumble on.
 */
export function leftOver(text: unknown): string[] {
  if (typeof text !== "string") return ["could not read"];
  if (!text) return [];
  const issues: string[] = [];

  if (FENCED_CODE_RE.test(text) || /`{3}/.test(text)) issues.push("code fence");
  FENCED_CODE_RE.lastIndex = 0;

  if (/`/.test(text)) issues.push("backtick");
  if (/\||\*\*|^#{1,6} /m.test(text)) issues.push("markdown mark");
  if (BARE_URL_RE.test(text)) issues.push("raw url");
  BARE_URL_RE.lastIndex = 0;
  if (MD_LINK_RE.test(text)) issues.push("markdown link");
  MD_LINK_RE.lastIndex = 0;
  if (EMOJI_RE.test(text)) issues.push("emoji");
  EMOJI_RE.lastIndex = 0;
  if (ULID_ID_RE.test(text)) issues.push("card id");
  ULID_ID_RE.lastIndex = 0;
  if (HARBOR_REF_RE.test(text)) issues.push("harbor ref");
  HARBOR_REF_RE.lastIndex = 0;

  let m: RegExpExecArray | null;
  const bracketScan = new RegExp(BRACKET_RE.source, "g");
  while ((m = bracketScan.exec(text)) !== null) {
    const inner = (m[1] ?? m[2] ?? "").trim();
    if (isDirection(inner)) {
      issues.push(`stage direction: ${inner.toLowerCase()}`);
    } else if (inner) {
      issues.push(`brackets: ${m[0]}`);
    }
  }

  return issues;
}

function isSentenceBreak(text: string, index: number): boolean {
  const ch = text[index];
  if (ch !== "." && ch !== "!" && ch !== "?") return false;
  // Don't split inside a decimal or version number like 3.14.
  if (ch === "." && /\d/.test(text[index - 1] ?? "") && /\d/.test(text[index + 1] ?? "")) {
    return false;
  }
  // Don't split after common abbreviations or single-letter initials.
  if (ch === ".") {
    const before = text.slice(0, index);
    const wordMatch = before.match(/([A-Za-z.]+)$/);
    if (wordMatch) {
      const w = wordMatch[1].toLowerCase();
      if (ABBREVIATIONS.has(w) || (w.length === 1 && /[a-z]/.test(w))) {
        return false;
      }
    }
  }
  const next = text[index + 1];
  return next === undefined || /\s/.test(next);
}

/**
 * Split spoken text into chunks of at most `max` characters at sentence ends,
 * never splitting inside a number or a name.
 */
export function chunks(text: unknown, max: number): string[] {
  if (typeof text !== "string" || !text.trim()) return [];
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 200;
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return [clean];

  const sentences: string[] = [];
  let start = 0;
  for (let i = 0; i < clean.length; i++) {
    if (isSentenceBreak(clean, i)) {
      const s = clean.slice(start, i + 1).trim();
      if (s) sentences.push(s);
      start = i + 1;
    }
  }
  const tail = clean.slice(start).trim();
  if (tail) sentences.push(tail);

  const out: string[] = [];
  let current = "";

  const pushOversized = (sentence: string) => {
    const words = sentence.split(" ");
    let buf = "";
    for (const w of words) {
      if (!buf) {
        buf = w;
      } else if (buf.length + 1 + w.length <= limit) {
        buf += " " + w;
      } else {
        out.push(buf);
        buf = w;
      }
    }
    if (buf) out.push(buf);
  };

  for (const s of sentences) {
    if (s.length > limit) {
      if (current) {
        out.push(current);
        current = "";
      }
      pushOversized(s);
      continue;
    }
    if (!current) {
      current = s;
    } else if (current.length + 1 + s.length <= limit) {
      current += " " + s;
    } else {
      out.push(current);
      current = s;
    }
  }
  if (current) out.push(current);
  return out;
}
