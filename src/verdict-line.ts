// The first line decides, and some things always go to a person (runway 153, part 1).
// Pure code: no network, no model, no clock. Nothing in Harbor calls it yet.
// It never merges and never says a merge may happen: all PASS means "a person may merge".
// src/cross-check.ts picks the reviewer; src/needs-person.ts holds the actions only a person takes. This reads files.

export type Kind = "build" | "review" | "approver";
export type Word = "READY" | "BLOCKED" | "PASS" | "CHANGES" | "APPROVE" | "ESCALATE";
export type First = { status: "verdict"; word: Word } | { status: "not a verdict"; line: string } | { status: "not there" } | { status: "could not read" };

const WORDS: Record<Kind, readonly Word[]> = { build: ["READY", "BLOCKED"], review: ["PASS", "CHANGES"], approver: ["APPROVE", "ESCALATE"] };
const LABEL: Record<Kind, string> = { build: "STATUS", review: "VERDICT", approver: "DECISION" };

/** Only the first line, only the exact word, with or without its label ("VERDICT: PASS"). "PASS, but" is not a pass. */
export function readFirstLine(text: unknown, kind: Kind): First {
  if (text === undefined || text === null) return { status: "not there" };
  if (typeof text !== "string" || !WORDS[kind]) return { status: "could not read" };
  const line = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0]!.trim();
  const m = new RegExp(`^(?:${LABEL[kind]}:\\s*)?([A-Z]+)$`).exec(line);
  const word = m && WORDS[kind].find((w) => w === m[1]);
  return word ? { status: "verdict", word } : { status: "not a verdict", line: line.slice(0, 80) };
}

export interface ReviewFile { by: string; round: number; text?: unknown }
export interface Round { status: "waiting" | "pass" | "changes" | "a person looks"; missing: string[]; unread: string[]; notVerdicts: string[]; changes: string[] }
/** Waits for everybody. Missing, unread and not-a-verdict are three lists; none of them is ever a pass. A review from another round doesn't count. */
export function round(reviews: unknown, expected: readonly string[], n: number): Round {
  const out: Round = { status: "waiting", missing: [], unread: [], notVerdicts: [], changes: [] };
  const want = [...new Set(Array.isArray(expected) ? expected.filter((e) => typeof e === "string" && e.trim()) : [])];
  if (!want.length || !Array.isArray(reviews)) return { ...out, status: "a person looks", missing: want };
  for (const who of want) {
    const mine = (reviews as ReviewFile[]).filter((r) => r && r.by === who && r.round === n), last = mine[mine.length - 1];
    const f = last ? readFirstLine(last.text, "review") : { status: "not there" as const };
    if (f.status === "not there") out.missing.push(who);
    else if (f.status === "could not read") out.unread.push(who);
    else if (f.status === "not a verdict") out.notVerdicts.push(who);
    else if (f.word === "CHANGES") out.changes.push(who);
  }
  if (out.missing.length) return out; // nobody is called back in the middle of a round
  if (out.unread.length || out.notVerdicts.length) return { ...out, status: "a person looks" };
  return { ...out, status: out.changes.length ? "changes" : "pass" };
}

export const MAX_RESUMES = 2;
export type Move =
  | { to: "wait"; why: string }
  | { to: "a person may merge" }
  | { to: "same builder"; resume: number; from: string[] }
  | { to: "a person"; why: string; open: string[] };
/** What happens after a round. `resumes` is how often the same builder was already called back. */
export function nextMove(r: Round, resumes: number, ask: MustAsk = { ask: false, reasons: [] }): Move {
  if (r.status === "waiting") return { to: "wait", why: `waiting for ${r.missing.join(", ")}` };
  const open = [...r.changes, ...r.unread, ...r.notVerdicts];
  if (r.status === "a person looks") return { to: "a person", why: "an answer could not be used as a verdict", open };
  if (r.status === "changes") {
    if (!Number.isInteger(resumes) || resumes < 0) return { to: "a person", why: "it is not known how often the builder was called back", open };
    return resumes >= MAX_RESUMES ? { to: "a person", why: `still open after ${MAX_RESUMES} tries`, open } : { to: "same builder", resume: resumes + 1, from: r.changes };
  }
  return ask.ask ? { to: "a person", why: ask.reasons.map((x) => `${x.what}: ${x.file}`).join("; "), open: [] } : { to: "a person may merge" };
}

export interface MustAsk { ask: boolean; reasons: { what: string; file: string }[] }
export interface DiffFacts { added?: Record<string, string[]> }
// Whole parts of a path, never bits of a word: "deliver" is not "live", "author" is not "auth".
const part = (words: string) => new RegExp(`(?:^|[/._-])(?:${words})(?:[/._-]|$)`, "i");
const PATHS: [string, RegExp][] = [
  ["money", part("billing|payments?|checkout|invoices?|pricing|spend|stripe")],
  ["sign-in or permissions", part("auth|oauth|sign-?in|login|sessions?|permissions?|roles?|access|rights")],
  ["database shape", part("migrations?|schema|schemas")],
  ["deploy or check settings", /(?:^|\/)(?:\.github\/|\.claude\/|wrangler\.(?:toml|jsonc?)$|harbor\.config\.env$|Dockerfile|setup\.sh$)/i],
  ["sending email", part("mail|email|smtp|mailbox")],
];
const LINES: [string, RegExp][] = [
  ["database shape", /\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX|VIEW)\b/i],
  ["a new secret or setting", /\b(?:process\.)?env\.[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)\b/],
];
/** Always a person, whatever the reviews say, and which file set it off. `added` holds the added lines per file, when the caller has them. */
export function mustAsk(files: unknown, facts: DiffFacts = {}): MustAsk {
  if (!Array.isArray(files) || files.some((f) => typeof f !== "string")) return { ask: true, reasons: [{ what: "the changed files could not be read", file: "(unknown)" }] };
  const reasons: MustAsk["reasons"] = [], add = (what: string, file: string) => { if (!reasons.some((r) => r.what === what && r.file === file)) reasons.push({ what, file }); };
  for (const f of files as string[]) {
    const test = /^(?:test|tests|docs)\//.test(f), lines = facts.added && Object.hasOwn(facts.added, f) ? facts.added[f] : undefined;
    if (!test) for (const [what, re] of PATHS) if (re.test(f)) add(what, f);
    if (/(?:^|\/)package\.json$/.test(f)) {
      // Without the lines it can't be told from a script change, so it asks.
      if (!lines || lines.some((l) => /^\s*"(?:@[\w.-]+\/)?[\w.-]+"\s*:\s*"(?:[\^~<>=]*\d|\*|latest|npm:|git|https?:|file:|workspace:)/.test(l) && !/^\s*"version"/.test(l))) add("a new or changed package", f);
    }
    if (!test && Array.isArray(lines)) for (const l of lines) for (const [what, re] of LINES) if (re.test(l)) add(what, f);
  }
  return { ask: reasons.length > 0, reasons };
}

export interface Look { ask: boolean; line: string }
const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f`*_\[\]<>|]/g, "?").slice(0, 80);
/** "Needs a person: …" or "Nothing here always needs a person". `unread` = files nobody read (a long list is cut): they count as needing a person. Never throws; no answer is `null`, never "nothing". */
export function lookLine(files: unknown, facts: DiffFacts = {}, unread = 0): Look {
  const n = Number.isInteger(unread) && unread > 0 ? unread : 0;
  const m = mustAsk(files, facts), items = m.reasons.map((r) => `${plain(r.what)} (${plain(r.file)})`);
  if (n) items.push(`${n} file${n === 1 ? "" : "s"} not read`);
  if (!items.length) return { ask: false, line: "Nothing here always needs a person" };
  const shown = items.slice(0, 3).join("; "), more = items.length - 3;
  return { ask: true, line: `Needs a person: ${shown}${more > 0 ? `, and ${more} more` : ""}` };
}
/** Added lines per file, from GitHub's patches. A file with no patch has no entry: "lines not known", not "no lines". */
export function addedFrom(files: { filename: string; patch?: string }[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const f of files) if (typeof f?.patch === "string") out[f.filename] = f.patch.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1));
  return out;
}
/*
 * setup.sh carries a copy of every src file, so nearly every change touches it. When each changed line in it is also a
 * changed line of another file here, it is only that copy, and the file itself says nothing. Anything else in it still asks.
 */
const END = ["HARBOR", "EOF"].join("_"); // in two pieces, so this file can be embedded itself
export function onlyCopies(files: { filename: string; patch?: string }[]): boolean {
  const lines = (p: string, sign: "+" | "-") => p.split("\n").filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3))).map((l) => l.slice(1));
  const setup = files.find((f) => f.filename === "setup.sh");
  if (typeof setup?.patch !== "string") return false; // not shown by GitHub: not known, so it asks
  const others = files.filter((f) => /^(?:src\/.+|wrangler\.toml|package\.json|tsconfig\.json)$/.test(f.filename));
  if (others.some((f) => typeof f.patch !== "string")) return false;
  for (const sign of ["+", "-"] as const) {
    const left = new Map<string, number>();
    for (const f of others) for (const l of lines(f.patch!, sign)) left.set(l, (left.get(l) ?? 0) + 1);
    for (const l of lines(setup.patch, sign)) {
      if (!l || l === END || (l.endsWith(` <<'${END}'`) && /^cat > src\/[\w./-]+ <<'\w+'$/.test(l)) || /^mkdir -p src\/[\w./-]+$/.test(l)) continue;
      const n = left.get(l) ?? 0; if (!n) return false; left.set(l, n - 1);
    }
  }
  return true;
}
/** For a pull request's files. `more` = files GitHub listed but we did not fetch. A throw here is `null` ("could not check"), never "nothing". */
export function needsOf(files: { filename: string; patch?: string }[], more = 0): Look | null {
  try { const own = onlyCopies(files) ? files.filter((f) => f.filename !== "setup.sh") : files; return lookLine(own.map((f) => f.filename), { added: addedFrom(own) }, more); } catch { return null; }
}
