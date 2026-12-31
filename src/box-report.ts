// Is the builder's box closed? (runway 151, part 2)
// Reads the builder's workflow file as text (the caller fetches it from GitHub, read only) and says, line by line,
// whether each door is closed, open, or "a rule only" (written down, nothing enforces it).
// Pure: no network, no model, no storage here except the small comparison helpers. Secrets are named, never valued.
// "could not read", "not on record" and "nothing found" are three different answers and never turn into "closed".

import { SECRET_NAME_RE, isSecretValue } from "./sandbox-policy";

export type BoxState = "closed" | "open" | "a rule only" | "not on record" | "could not read";
export interface BoxLine { key: string; state: BoxState; detail: string }
export interface BoxReport {
  status: "read" | "could_not_read" | "nothing_found";
  platform: string; // "Linux" | "Mac" | "Windows" | "self-hosted" | "not on record" | mixes, joined with " + "
  lines: BoxLine[];
  secrets: string[]; // names only
}

export const MAX_WORKFLOW_CHARS = 200_000;
export const GITHUB_JOB_MAX_MINUTES = 360;
/** The builder's own credentials: it cannot run without them, so they do not open the box by themselves. */
const OWN_SECRETS = new Set(["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "GITHUB_TOKEN"]);
const RANK: Record<BoxState, number> = { closed: 0, "a rule only": 1, "not on record": 2, "could not read": 2, open: 3 };
const NOTHING = (status: BoxReport["status"]): BoxReport => ({ status, platform: "not on record", lines: [], secrets: [] });

/** A name made safe to print: no control characters, no @ (it would mention someone), no backticks, short. */
export function shown(s: unknown): string {
  const t = String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029`]/g, " ").replace(/@/g, "＠").replace(/\s+/g, " ").trim();
  return t ? (t.length > 60 ? `${t.slice(0, 57)}...` : t) : "(blank)";
}

const clean = (v: string): string => v.replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "").trim();
const indentOf = (l: string): number => l.length - l.trimStart().length;

function runners(lines: string[]): string[] {
  const out: string[] = [];
  lines.forEach((l, i) => {
    const m = l.match(/^\s*runs-on:\s*(.*)$/);
    if (!m) return;
    let v = clean(m[1] ?? "");
    if (!v) { // a list on the next lines
      const parts: string[] = [];
      for (let j = i + 1; j < lines.length && /^\s*-\s+/.test(lines[j]!); j++) parts.push(clean(lines[j]!.replace(/^\s*-\s+/, "")));
      v = parts.join(" ");
    }
    out.push(v.toLowerCase());
  });
  return out;
}

function platformOf(r: string): string | null {
  if (!r || r.includes("${{")) return null;
  if (r.includes("self-hosted")) return "self-hosted";
  if (r.includes("macos")) return "Mac";
  if (r.includes("windows")) return "Windows";
  if (r.includes("ubuntu") || r.includes("linux")) return "Linux";
  return null;
}

function writeScopes(lines: string[]): { found: boolean; writes: string[]; unreadable: boolean } {
  let found = false, unreadable = false;
  const writes = new Set<string>();
  lines.forEach((l, i) => {
    const m = l.match(/^(\s*)permissions:\s*(.*)$/);
    if (!m) return;
    found = true;
    const inline = clean(m[2] ?? "");
    if (inline) {
      if (inline === "write-all") writes.add("everything");
      else if (inline === "read-all" || inline === "{}") { /* nothing */ }
      else if (inline.startsWith("{")) for (const p of inline.matchAll(/([\w-]+)\s*:\s*([\w-]+)/g)) { if (p[2] === "write") writes.add(p[1]!); }
      else unreadable = true; // an expression or something odd: never read as "read only"
      return;
    }
    const base = indentOf(l);
    let any = false;
    for (let j = i + 1; j < lines.length; j++) {
      const n = lines[j]!;
      if (!n.trim() || /^\s*#/.test(n)) continue;
      if (indentOf(n) <= base) break;
      const p = n.match(/^\s*([\w-]+)\s*:\s*([\w-]+)\s*(?:#.*)?$/);
      if (!p) { unreadable = true; continue; }
      any = true;
      if (p[2] === "write") writes.add(p[1]!);
    }
    if (!any && !unreadable) { /* an empty block grants nothing */ }
  });
  return { found, writes: [...writes], unreadable };
}

/** Read the workflow text. `text` null (or not a string) = it could not be fetched. Never throws. */
export function readBox(text: string | null | undefined): BoxReport {
  try {
    if (typeof text !== "string") return NOTHING("could_not_read");
    if (!text.trim()) return NOTHING("nothing_found");
    if (text.length > MAX_WORKFLOW_CHARS || text.includes("\u0000")) return NOTHING("could_not_read");
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    if (!lines.some((l) => /^jobs:\s*(?:#.*)?$/.test(l)) || !lines.some((l) => /^\s*(?:steps|uses|runs-on):/.test(l))) return NOTHING("could_not_read"); // not a workflow we can read: never "closed"

    const out: BoxLine[] = [];

    // keys: secrets by name, never by value
    const names = new Set<string>();
    let inherit = false;
    for (const l of lines) {
      if (/^\s*#/.test(l)) continue;
      for (const m of l.matchAll(/secrets\.([A-Za-z_][A-Za-z0-9_]*)/g)) names.add(m[1]!);
      for (const m of l.matchAll(/secrets\[\s*['"]([^'"]{1,80})['"]\s*\]/g)) names.add(shown(m[1]));
      if (/^\s*secrets:\s*inherit\b/.test(l)) inherit = true;
    }
    const literal = new Set<string>();
    for (const l of lines) {
      const m = l.match(/^\s*([A-Za-z_][\w.-]*)\s*:\s*(\S.*)$/);
      if (!m || /^\s*#/.test(l)) continue;
      const v = clean(m[2]!);
      if (v.includes("${{")) continue;
      if (isSecretValue(v) || (SECRET_NAME_RE.test(m[1]!) && /^[A-Za-z0-9+/_=.-]{24,}$/.test(v))) literal.add(shown(m[1]));
    }
    const secrets = [...names].sort();
    const extra = secrets.filter((n) => !OWN_SECRETS.has(n));
    const kd = [`secrets named: ${secrets.length ? secrets.join(", ") : "none"}`, ...(inherit ? ["secrets: inherit hands over every secret"] : []), ...(literal.size ? [`a secret-looking value is written in the file under: ${[...literal].join(", ")}`] : [])].join("; ");
    out.push({ key: "keys", state: extra.length || inherit || literal.size ? "open" : "closed", detail: kd });

    // writes
    const w = writeScopes(lines);
    out.push(
      w.unreadable ? { key: "writes", state: "could not read", detail: "a permissions entry could not be read" }
      : !w.found ? { key: "writes", state: "not on record", detail: "no permissions block, so the repo's default token rights apply and are not in this file" }
      : w.writes.length ? { key: "writes", state: "open", detail: `may write: ${w.writes.map(shown).join(", ")}` }
      : { key: "writes", state: "closed", detail: "permissions are read only" },
    );

    // runner / platform
    const rs = runners(lines);
    const plats = rs.map(platformOf);
    const known = [...new Set(plats.filter((p): p is string => !!p))];
    const platform = !rs.length || plats.some((p) => !p) && !known.length ? "not on record" : known.join(" + ") + (plats.some((p) => !p) ? " + not on record" : "");
    const onMac = known.includes("Mac");

    // network
    const block = /egress-policy:\s*["']?block/i.test(text);
    const audit = /egress-policy:\s*["']?audit/i.test(text);
    const tools = /--allowedTools\b/.test(text);
    const net = block
      ? onMac || !known.length ? { state: "a rule only" as BoxState, detail: `an egress block is written, but limits on started commands work on Linux, not on a Mac (runner: ${platform})` } : { state: "closed" as BoxState, detail: `egress is blocked (runner: ${platform}; limits on started commands work on Linux)` }
      : audit ? { state: "a rule only" as BoxState, detail: "egress is only watched, not stopped" }
      : tools ? { state: "a rule only" as BoxState, detail: `--allowedTools limits which tools start, not what a started command reaches (runner: ${platform}; network limits on started commands work on Linux, not on a Mac)` }
      : { state: "open" as BoxState, detail: `no network limit is written (runner: ${platform}; network limits on started commands work on Linux, not on a Mac)` };
    out.push({ key: "network", ...net });

    // time limit
    const limits = lines.filter((l) => /^\s*timeout-minutes:/.test(l)).map((l) => clean(l.replace(/^\s*timeout-minutes:/, "")));
    const jobs = Math.max(rs.length, 1);
    if (limits.some((v) => !/^\d+$/.test(v))) out.push({ key: "time limit", state: "could not read", detail: "a timeout-minutes value is not a plain number" });
    else if (limits.length < jobs) out.push({ key: "time limit", state: "open", detail: limits.length ? `${jobs - limits.length} of ${jobs} jobs have no limit (GitHub stops a job after ${GITHUB_JOB_MAX_MINUTES} minutes)` : `no limit written (GitHub stops a job after ${GITHUB_JOB_MAX_MINUTES} minutes)` });
    else {
      const n = limits.map(Number);
      const top = Math.max(...n);
      out.push(
        n.some((x) => x === 0) ? { key: "time limit", state: "a rule only", detail: "timeout-minutes 0 is not a limit" }
        : top > GITHUB_JOB_MAX_MINUTES ? { key: "time limit", state: "a rule only", detail: `${top} minutes is written, but GitHub stops a job at ${GITHUB_JOB_MAX_MINUTES}` }
        : top === GITHUB_JOB_MAX_MINUTES ? { key: "time limit", state: "open", detail: `${top} minutes is GitHub's own maximum, so it limits nothing extra` }
        : { key: "time limit", state: "closed", detail: `${top} minutes` },
      );
    }

    // fresh each time
    out.push(
      !rs.length || plats.some((p) => !p) ? { key: "fresh each time", state: "not on record", detail: "the runner is not named in a form that can be read" }
      : known.includes("self-hosted") ? { key: "fresh each time", state: "open", detail: "a self-hosted runner can keep files between runs" }
      : { key: "fresh each time", state: "closed", detail: `GitHub-hosted ${platform} runner: a new machine for each run` },
    );

    const unknown = out.filter((l) => l.state === "not on record" || l.state === "could not read").map((l) => l.key);
    out.push({ key: "not on record", state: unknown.length ? "not on record" : "closed", detail: unknown.length ? unknown.join(", ") : "nothing is missing" });
    return { status: "read", platform, lines: out, secrets };
  } catch {
    return NOTHING("could_not_read");
  }
}

/** The reply. `path` is only the file's path. Never throws. */
export function boxText(r: BoxReport, path = "claude.yml"): string {
  try {
    const head = `📦 Box check for ${shown(path)} (read only, nothing was changed).`;
    if (r.status === "could_not_read") return `${head} Could not read the workflow, so I can't say it is closed.`;
    if (r.status === "nothing_found") return `${head} Nothing found: the file is empty.`;
    const mac = "Network limits on started commands work on Linux, not on a Mac.";
    return [head, ...r.lines.map((l) => (l.key === "not on record" ? `• Not known from the file: ${l.detail}` : `• ${l.key}: ${l.state} — ${l.detail}`)), mac].join("\n");
  } catch { return "📦 Box check: could not read the workflow."; }
}

// ── weekly comparison ────────────────────────────────────────────────────────

export interface BoxMemory { rows: Record<string, BoxState>; secrets: string[]; unread: boolean }

/** Pure. What got worse since `prev`; a first look has nothing to compare and says nothing. */
export function worsened(prev: BoxMemory | null, cur: BoxReport): { said: string[]; next: BoxMemory | null } {
  const base: BoxMemory | null = prev && typeof prev === "object" && prev.rows && typeof prev.rows === "object" ? prev : null;
  if (cur.status !== "read") {
    // An unread file is worse than a read one, said once; the last good answer is kept to compare with later.
    if (cur.status === "could_not_read") return { said: base?.unread ? [] : ["the workflow could not be read, so nothing can be called closed"], next: { rows: base?.rows ?? {}, secrets: base?.secrets ?? [], unread: true } };
    return { said: base?.unread ? [] : ["the workflow file is empty: nothing found"], next: { rows: base?.rows ?? {}, secrets: base?.secrets ?? [], unread: true } };
  }
  const rows = Object.fromEntries(cur.lines.map((l) => [l.key, l.state] as const)) as Record<string, BoxState>;
  const said: string[] = [];
  if (base && Object.keys(base.rows).length) {
    for (const l of cur.lines) {
      const was = base.rows[l.key];
      if (was && RANK[l.state] > RANK[was]) said.push(`${l.key}: ${was} → ${l.state}`);
    }
    for (const n of cur.secrets) if (!base.secrets.includes(n)) said.push(`new secret named: ${n}`);
  }
  return { said, next: { rows, secrets: cur.secrets, unread: false } };
}

let chain: Promise<unknown> = Promise.resolve();
/** Runs one check at a time, so two events at once read and store in turn and one change is told once. */
export function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

export interface BoxStore { get(): Promise<BoxMemory | null>; put(m: BoxMemory): Promise<void> }

/**
 * The weekly look. `fetchText` returns the file's text, or null when it could not be read (a throw counts as null).
 * `tell` is called with the worse answers only. It tells first and stores after, so a restart between the two says it again rather than never.
 * Never throws: a failure here must not stop the job it sits beside.
 */
export function weeklyBox(fetchText: () => Promise<string | null>, store: BoxStore, tell: (lines: string[]) => Promise<unknown>): Promise<{ told: number }> {
  return inTurn(async () => {
    try {
      const text = await fetchText().catch(() => null);
      const prev = await store.get().catch(() => null);
      const { said, next } = worsened(prev, readBox(text));
      if (said.length) await tell(said);
      if (next) await store.put(next);
      return { told: said.length };
    } catch {
      return { told: 0 };
    }
  });
}
