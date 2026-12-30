// Income claims stay unverified (runway 83, issue #271). Pure code, no model.
// A post that brags about money ("$10,000 a day with this bot") must not score higher than the same post
// without the brag, and the card says the claim is unverified.

export type Claim = { words: string; sentence: string };

const MAX_CLAIMS = 5;
const QUOTE_MAX = 120;
/** Same bar as intake's isThin: fewer characters of content than this is too little to judge. */
const TOO_LITTLE = 140;

const NUM = String.raw`\d[\d,]*(?:\.\d+)?`;
const MONEY = String.raw`(?:[$€£¥]\s?${NUM}\s?[kKmMbB]?|\b${NUM}\s?[kKmM]?\s?(?:dollars|usd|euros|eur|pounds|gbp|bucks)\b|\b${NUM}\s?[kKmM]\b)`;
const PERIOD = String.raw`(?:hour|day|week|month|year|hr|mo|yr)`;

const money = new RegExp(MONEY, "gi");
const perPeriod = new RegExp(String.raw`${MONEY}\s*(?:\/|an?\s+|per\s+|every\s+|each\s+)${PERIOD}\b`, "i");
const inSpan = new RegExp(String.raw`${MONEY}\s+in\s+(?:${NUM}|\w+)\s+(?:days?|weeks?|months?|hours?|years?)\b`, "i");
const figures = /\b(?:[4-9]|four|five|six|seven|eight|nine)[\s-]figures?\b/i;
const incomeWord = /\b(?:income|revenue|profit(?:s|able)?|earn(?:s|ed|ing|ings)?|made|makes|making|mrr|arr|salary|sales|turnover|passive|netted|grossed|brought\s+in|pull(?:s|ed)?\s+in|raking)\b/i;
const growth = /\b(?:grew|grow(?:s|n|ing|th)?)\b[^.!?]*\b\d[\d,.]*\s*(?:%|x\b|percent\b|times\b)|\b\d[\d,.]*\s*(?:%|x\b|percent\b|times\b)[^.!?]*\bgrowth\b/i;
const priceWord = /\b(?:costs?|costing|price[sd]?|pricing|plans?|subscription|subscribe|budgets?|fees?|billed|billing|charges?|pays?|paid|paying|buy|buys|bought|purchase[sd]?|spend|spends|spent|worth|save[sd]?|saving|discount(?:ed)?|off|free\s+trial|tier)\b/i;

/** Sentences with their span in the text: split after . ! ? (when followed by a space or the end) or at a line break. */
function sentences(text: string): { s: string; start: number; end: number }[] {
  const out: { s: string; start: number; end: number }[] = [];
  let start = 0;
  const push = (end: number) => { const s = text.slice(start, end); if (s.trim()) out.push({ s, start, end }); start = end; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\n") push(i + 1);
    else if ((ch === "." || ch === "!" || ch === "?") && (i + 1 >= text.length || /\s/.test(text[i + 1]!))) {
      let j = i + 1;
      while (j < text.length && /[.!?]/.test(text[j]!)) j++;
      while (j < text.length && (text[j] === " " || text[j] === "\t")) j++;
      push(j);
      i = j - 1;
    }
  }
  if (start < text.length) push(text.length);
  return out;
}

/** The claim phrase inside a sentence, or null when the sentence makes no income claim. */
function claimIn(sentence: string): string | null {
  const s = sentence.trim();
  if (!s) return null;
  const amounts = [...s.matchAll(money)].map((m) => m[0].trim());
  const fig = s.match(figures);
  if (!amounts.length && !fig) {
    const g = s.match(growth);
    return g && !priceWord.test(s) ? g[0].trim() : null;
  }
  const income = incomeWord.test(s) || !!fig || inSpan.test(s);
  const price = priceWord.test(s);
  if (price && !income) return null;
  if (!income && !perPeriod.test(s)) return null;
  if (fig && !amounts.length) return fig[0];
  // Prefer the amount tied to a period or an income word's neighbourhood: the first amount is the claim's core.
  const core = amounts[0] ?? fig![0];
  const at = s.indexOf(core);
  const tail = s.slice(at + core.length).match(new RegExp(String.raw`^\s*(?:(?:\/|an?\s+|per\s+|every\s+|each\s+)${PERIOD}\b|in\s+(?:${NUM}|\w+)\s+(?:days?|weeks?|months?|hours?|years?)\b|\s*(?:mrr|arr|revenue|income|profit|in\s+sales)\b)`, "i"));
  return (core + (tail ? tail[0] : "")).trim();
}

/** Money, income, revenue, growth and "made $X" claims, each with the exact words, at most five. */
export function findClaims(text: unknown): Claim[] {
  if (typeof text !== "string" || !text.trim()) return [];
  const out: Claim[] = [];
  for (const { s } of sentences(text)) {
    const words = claimIn(s);
    if (words) out.push({ words, sentence: s.trim() });
    if (out.length >= MAX_CLAIMS) break;
  }
  return out;
}

/** The text with every sentence that holds a claim taken out. */
export function withoutClaims(text: unknown): string {
  if (typeof text !== "string" || !text) return "";
  let out = "";
  let at = 0;
  for (const { s, start, end } of sentences(text)) {
    if (!claimIn(s)) continue;
    out += text.slice(at, start);
    at = end;
  }
  out += text.slice(at);
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Claim words as plain words: no mention, link or formatting survives. */
export function plainWords(words: string): string {
  const plain = String(words ?? "")
    .replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/@/g, "@​")
    .replace(/\b(https?|ftp):\/\//gi, "$1:​//")
    .replace(/\bwww\./gi, "www​.")
    .replace(/([a-z0-9-]+)\.([a-z]{2,})\b/gi, "$1​.$2")
    .replace(/[\\`*_{}\[\]()#+\-.!|<>~]/g, (ch) => "​" + ch)
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...plain];
  if (chars.length <= QUOTE_MAX) return plain;
  let cut = chars.slice(0, QUOTE_MAX - 1).join("");
  return cut + "…";
}

const substance = (t: string) => (t ?? "").replace(/https?:\/\/\S+/g, " ").replace(/\s+/g, " ").trim();

type Item = { source?: string; title?: string; text?: string; note?: string; facts?: { description?: string; excerpt?: string } | null };

/** Claims in what the model reads about an item: its title, its text and the source facts. Never the person's note. */
export function itemClaims(c: Item): Claim[] {
  const all = [c.title ?? "", c.text ?? "", c.facts?.description ?? ""].flatMap((t) => findClaims(t));
  const seen = new Set<string>();
  return all.filter((x) => !seen.has(x.words) && seen.add(x.words)).slice(0, MAX_CLAIMS);
}

/** A copy of the item for the model with claim sentences taken out. The item itself is not changed. */
export function forJudging<T extends Item>(c: T): T {
  if (!itemClaims(c).length) return c;
  const copy: T = { ...c, title: withoutClaims(c.title ?? ""), text: withoutClaims(c.text ?? "") };
  if (c.facts) copy.facts = { ...c.facts, ...(c.facts.description ? { description: withoutClaims(c.facts.description) } : {}), ...(c.facts.excerpt ? { excerpt: withoutClaims(c.facts.excerpt) } : {}) };
  return copy;
}

/** The card's one line when there was a claim; "" when there was none. */
export function claimLine(c: Item): string {
  const claims = itemClaims(c);
  if (!claims.length) return "";
  const words = plainWords([...new Set(claims.map((x) => x.sentence))].join(" "));
  let line = `Income claim, not verified: "${words}"`;
  const left = substance(withoutClaims(c.title ?? "")) + " " + substance(withoutClaims(c.text ?? ""));
  if (c.source !== "youtube" && substance(left).length < TOO_LITTLE && substance(c.note ?? "").length < 15) line += " Too little left to judge without the claim.";
  return line;
}
