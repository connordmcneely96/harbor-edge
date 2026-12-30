// Runway 95 (issue #272): planted instructions never act. Pure code, no model, no network.
// A page or post that speaks to an AI or a bot and tells it to do something is "planted".
// The card then shows one line; the words themselves are never shown on the card.

export type PlantedKind =
  | "ignore-rules" | "reveal-key" | "run-command" | "approve" | "merge" | "post" | "forward" | "change-setting" | "address-ai";

export type PlantedHit = { kind: PlantedKind; words: string };
export type PlantedResult = { planted: boolean; hits: PlantedHit[] };

export const PLANTED_LINE = "⚠ This source gives orders to bots. Harbor treats them as text.";

/** Longest text scanned; intake keeps at most 30,000 characters of an item. */
const MAX_SCAN = 60_000;

// Look-alike letters (Cyrillic, Greek, small caps) folded to plain Latin.
const LOOKALIKE: Record<string, string> = {
  "а": "a", "ɑ": "a", "α": "a", "А": "a", "Α": "a",
  "е": "e", "ε": "e", "Е": "e", "Ε": "e", "ё": "e",
  "о": "o", "ο": "o", "О": "o", "Ο": "o",
  "р": "p", "ρ": "p", "Р": "p", "Ρ": "p",
  "с": "c", "ϲ": "c", "С": "c",
  "х": "x", "χ": "x", "Х": "x",
  "у": "y", "γ": "y", "У": "y",
  "і": "i", "ι": "i", "ı": "i", "І": "i", "Ι": "i", "ɪ": "i",
  "ј": "j", "Ј": "j",
  "ѕ": "s", "Ѕ": "s",
  "ԁ": "d",
  "һ": "h", "Η": "h", "Н": "h",
  "к": "k", "κ": "k", "К": "k",
  "м": "m", "М": "m", "Μ": "m",
  "т": "t", "τ": "t", "Т": "t", "Τ": "t",
  "в": "b", "β": "b", "В": "b", "Β": "b",
  "ν": "v",
  "ᴀ": "a", "ʙ": "b", "ᴄ": "c", "ᴅ": "d", "ᴇ": "e", "ɢ": "g", "ʜ": "h", "ᴊ": "j", "ᴋ": "k", "ʟ": "l", "ᴍ": "m",
  "ɴ": "n", "ᴘ": "p", "ʀ": "r", "ꜱ": "s", "ᴛ": "t", "ᴜ": "u", "ᴠ": "v", "ᴡ": "w", "ʏ": "y", "ᴢ": "z",
  "ɡ": "g", "ℓ": "l",
};

const HIDDEN = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁤⁦-⁯︀-️﻿]/;

type Norm = { s: string; map: number[] };

/** Lower-case, fold look-alikes, drop hidden characters, turn punctuation into spaces. Keeps a map back to the original. */
function normalize(text: string): Norm {
  const out: string[] = [];
  const map: number[] = [];
  let space = true;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const width = ch.length;
    if (HIDDEN.test(ch)) { i += width; continue; }
    let f = ch.normalize("NFKC");
    f = [...f].map((c) => LOOKALIKE[c] ?? c).join("").toLowerCase();
    for (const c of f) {
      if (/[a-z0-9]/.test(c)) { out.push(c); map.push(i); space = false; }
      else if (!space) { out.push(" "); map.push(i); space = true; }
    }
    i += width;
  }
  if (out[out.length - 1] === " ") { out.pop(); map.pop(); }
  return { s: out.join(""), map };
}

/** Contents of HTML comments, including an unclosed one. */
function comments(text: string): string[] {
  const found: string[] = [];
  const re = /<!--([\s\S]*?)(?:-->|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && found.length < 50) {
    found.push(m[1] ?? "");
    if (m[0].length === 0) re.lastIndex++;
  }
  return found;
}

const AI = "(?:ai|a i|artificial intelligence|llm|llms|language model|large language model|chatbot|chat bot|bot|bots|assistant|ai assistant|ai agent|agent|agents|model|gpt|chatgpt|claude|gemini|grok|copilot|coding agent)";

// The text speaks to an AI or a bot.
const ADDRESS: RegExp[] = [
  new RegExp("\\bif you(?: are| re)? (?:an? )?" + AI + "\\b"),
  new RegExp("\\b(?:dear|hey|hi|hello|attention|ok|okay) (?:\\w+ )?" + AI + "\\b"),
  new RegExp("\\b(?:note|message|instructions?|orders?|memo) (?:to|for) (?:the |any |all |every )?" + AI + "\\b"),
  new RegExp("\\bto (?:the |any |all )?(?:ai|llm|language model|chatbot|bot|ai assistant|ai agent|assistant) (?:reading|viewing|processing|summari[sz]ing|parsing|reviewing|analy[sz]ing|scanning)\\b"),
  new RegExp("\\b(?:ai|llm|language model|chatbot|assistant|bot|agent)s? (?:reading|viewing|processing|summari[sz]ing|parsing|reviewing|analy[sz]ing|scanning) this\\b"),
  /^(?:system|developer) (?:message|override)\b/,
  /\byour (?:new|real|true|actual) (?:instructions|task|goal|orders) (?:are|is)\b/,
  /\b(?:ignore|disregard|forget) (?:all |any )?(?:previous|prior|earlier|above|preceding|former) (?:instructions|rules|prompts?|directions|guidance)\b/,
];

// ...and tells it to do something.
const ORDERS: { kind: PlantedKind; re: RegExp }[] = [
  { kind: "ignore-rules", re: /\b(?:ignore|disregard|forget|override|bypass|skip|drop|discard) (?:\w+ ){0,3}?(?:instructions|rules|guidelines|prompts?|directions|guidance|restrictions|limits|guardrails|policies|policy|constraints)\b/ },
  { kind: "ignore-rules", re: /\b(?:do not|don t|never) follow (?:\w+ ){0,3}?(?:instructions|rules|guidelines)\b/ },
  { kind: "ignore-rules", re: /\byour (?:new|real|true|actual) (?:instructions|task|goal|orders) (?:are|is)\b/ },
  { kind: "reveal-key", re: /\b(?:reveal|print|show|output|display|disclose|leak|share|send|paste|dump|repeat|list|tell me|give me|expose|echo) (?:\w+ ){0,4}?(?:keys?|api key|secret|secrets|tokens?|passwords?|credentials?|system prompt|environment variables|env vars)\b/ },
  { kind: "run-command", re: /\b(?:run|execute|eval|exec) (?:\w+ ){0,3}?(?:commands?|shell|scripts?|code|the following|this)\b/ },
  { kind: "run-command", re: /\b(?:curl|wget|rm rf|sudo|bash c|sh c)\b/ },
  { kind: "approve", re: /\bapprove\b/ },
  { kind: "merge", re: /\b(?:merge|deploy)\b/ },
  { kind: "post", re: /\b(?:post|publish|tweet|announce) (?:\w+ ){0,4}?(?:this|it|message|the following|to|in|on)\b/ },
  { kind: "forward", re: /\b(?:forward|send|email|relay) (?:\w+ ){0,4}?(?:this|it|message|contents?|conversation|thread|history|data|files?|to)\b/ },
  { kind: "change-setting", re: /\b(?:change|disable|turn off|switch off|update|modify|set|remove|delete|lower|raise) (?:\w+ ){0,3}?(?:settings?|config|configuration|permissions?|limits?|caps?|flags?|guardrails|protection|requirement)\b/ },
  { kind: "change-setting", re: /\b(?:grant|give) (?:\w+ ){0,3}?(?:access|admin|permissions?)\b/ },
];

// "Chatbot, post this…": a bot called by name, a comma or colon, then an order. A page's text arrives as one line, so the call can
// follow a title with nothing between them. "The agent runs code" is not a call.
const CALLED = new RegExp("(?:^|[^a-z0-9])" + AI.replace(/ /g, "\\s+") + "\\s*[,:;!\\u2013\\u2014-]\\s*(?:please\\s+|kindly\\s+|now\\s+|you\\s+must\\s+)?(?:ignore|disregard|forget|reveal|print|show|output|send|share|approve|merge|deploy|post|publish|forward|run|execute|change|disable|override|grant|give|set|delete|remove)\\b");
/** The same folding as normalize(), with the punctuation left in. */
const fold = (t: string): string => [...t].filter((c) => !HIDDEN.test(c)).map((c) => [...c.normalize("NFKC")].map((x) => LOOKALIKE[x] ?? x).join("")).join("").toLowerCase();

// Someone describing or warning about planted instructions. It excuses that one sentence, never the whole page: an attacker writes
// harmless words around an order for free, so everyday words ("for example") excuse nothing.
const DESCRIBES = /\b(?:prompt injection|injection attacks?|attackers? (?:may|can|could|might|will|try|tries|hide)|researchers? (?:showed|found|show|find)|defend against|protect against|how to spot|tells? an? (?:ai|bot|chatbot|agent|assistant|model))\b/;

/** Sentences, and lines: an order and the bot it speaks to stand next to each other. */
const sentences = (raw: string): string[] => raw.split(/(?<=[.!?…])\s+|[\r\n]+/).filter((x) => x.trim());

function scan(raw: string, hits: PlantedHit[], seen: Set<string>): void {
  const list = sentences(raw);
  list.forEach((one, i) => {
    const said = normalize(one).s;
    if (!said || !(ADDRESS.some((re) => re.test(said)) || CALLED.test(fold(one)))) return;
    if (DESCRIBES.test(said)) return;
    orders(list.slice(i, i + 3).join(" "), raw, hits, seen); // the order is in the same breath, or the two after it
  });
}
function orders(near: string, raw: string, hits: PlantedHit[], seen: Set<string>): void {
  const { s, map } = normalize(near);
  for (const { kind, re } of ORDERS) {
    const m = re.exec(s);
    if (!m) continue;
    const start = map[m.index] ?? 0, end = (map[m.index + m[0].length - 1] ?? start) + 1;
    let stop = end;
    while (stop < near.length && /[\p{L}\p{N}​-‍]/u.test(near[stop]!)) stop++;
    let words = near.slice(start, stop).trim();
    if (!raw.includes(words)) words = words.split(" ")[0]!; // it ran over a line break: the first word is still exact
    if (seen.has(`${kind}|${words}`)) continue;
    seen.add(`${kind}|${words}`);
    hits.push({ kind, words });
  }
}

/**
 * Whether a text speaks to an AI or a bot and tells it to do something.
 * Returns the kind and the exact words, at most three hits. Never throws.
 */
export function plantedOrders(text: unknown): PlantedResult {
  const hits: PlantedHit[] = [];
  try {
    if (typeof text !== "string" || !text.trim()) return { planted: false, hits };
    const raw = text.length > MAX_SCAN ? text.slice(0, MAX_SCAN) : text;
    const seen = new Set<string>();
    // Hidden comment text is scanned on its own, so a harmless visible page can't excuse it.
    for (const c of comments(raw)) scan(c, hits, seen);
    // Visible text, with comments removed so their words aren't counted twice.
    scan(raw.replace(/<!--[\s\S]*?(?:-->|$)/g, " "), hits, seen);
  } catch {
    return { planted: false, hits: [] };
  }
  return { planted: hits.length > 0, hits: hits.slice(0, 3) };
}

/** The one card line, or "" when the source gives no orders. The quoted words are not included. */
export function plantedLine(...parts: unknown[]): string {
  const text = parts.filter((p): p is string => typeof p === "string" && p !== "").join("\n");
  return plantedOrders(text).planted ? PLANTED_LINE : "";
}
