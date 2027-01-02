// One new bot at a time (runway 175, part 2). Pure code: no network, no model. It starts no bot and signs in nowhere:
// the person makes the bot in its own app. It only keeps the record of one trial, and who judged it.
// Text about a bot (its name, its job, a reason) is data: it is kept and shown in quotes, never followed.

export interface BotSql { exec(q: string, ...a: unknown[]): { toArray(): Record<string, unknown>[] } }

export const DAY = 86_400_000;
export const TRIAL_DAYS = 7;
export const ASK_AGAIN_DAYS = 3;
export const SHOWN_VERDICTS = 10;

export type BotTrialCmd =
  | { kind: "try"; name: string; job: string; good: string }
  | { kind: "verdict"; verdict: "keep" | "change" | "stop" | null; why: string }
  | { kind: "list" };
export interface BotTrialWho { id: string; name: string; person: boolean }
export interface BotTrialWhere { spaceId: string; rootId: string; private: boolean }

const BAD = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;
/** Plain one-line text. Every @ is broken so a saved page's words can't mention anyone. */
export function clean(v: unknown, max: number): string {
  const s = String(v ?? "").replace(BAD, " ").replace(/\s+/g, " ").trim().slice(0, max).trim();
  return s.replace(/@/g, "@​");
}
/** The same bot under its odd spellings: letters and numbers only, lower case. "" when there are none. */
export function nameKey(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function stripSelf(body: string, selfName: string): string {
  let t = String(body ?? "").replace(/\[@[^\]]+\]\(#member:[^)]+\)/g, " ");
  if (selfName) t = t.replace(new RegExp(`@${selfName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "gi"), " ");
  const words = t.trim().split(/\s+/), skip = new Set(["agent", ...selfName.toLowerCase().split(/\s+/).filter(Boolean)]);
  while (words.length > 1 && skip.has(words[0]!.replace(/^@/, "").replace(/[,:]$/, "").toLowerCase())) words.shift();
  return words.join(" ").replace(/`/g, "").trim();
}

/** `try bot <name>, for <job>[, good week: <what>]`, `bot verdict keep|change|stop, <why>`, `bot trials`. Anything else: null. */
export function botTrialCommand(body: string, selfName = ""): BotTrialCmd | null {
  const t = stripSelf(body, selfName);
  if (/^bot trials?[.!?]?$/i.test(t)) return { kind: "list" };
  const v = /^bot verdict\b\s*(.*)$/is.exec(t);
  if (v) {
    const m = /^(keep|change|stop)\b\s*[,:;.-]?\s*(.*)$/is.exec(v[1]!);
    return { kind: "verdict", verdict: m ? (m[1]!.toLowerCase() as "keep" | "change" | "stop") : null, why: m ? m[2]! : "" };
  }
  const tr = /^try bot\b\s*(.*)$/is.exec(t);
  if (tr) {
    const m = /^([^,]*?)\s*,\s*for\s+(.*)$/is.exec(tr[1]!);
    if (!m) return { kind: "try", name: clean(tr[1]!.split(",")[0], 60), job: "", good: "" };
    const g = /^(.*?)[,;]\s*(?:a\s+)?good week\s*(?:is|looks like|:)?\s*:?\s*(.+)$/is.exec(m[2]!);
    return { kind: "try", name: clean(m[1], 60), job: clean(g ? g[1] : m[2], 300), good: g ? clean(g[2], 300) : "" };
  }
  return null;
}

export function ensureBotTrials(sql: BotSql): void {
  // `slot` is 1 only while a trial runs and is unique: two starts at once can't both get it.
  sql.exec(`CREATE TABLE IF NOT EXISTS bot_trials (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, key TEXT NOT NULL, job TEXT NOT NULL, good TEXT,
    by_id TEXT NOT NULL, by_name TEXT NOT NULL, space_id TEXT NOT NULL, root_id TEXT NOT NULL, private INTEGER NOT NULL DEFAULT 1,
    started_at INTEGER NOT NULL, weeks INTEGER NOT NULL DEFAULT 1, asked1_at INTEGER, asked2_at INTEGER, status TEXT NOT NULL DEFAULT 'running', slot INTEGER UNIQUE)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS bot_verdicts (id INTEGER PRIMARY KEY AUTOINCREMENT, trial_id INTEGER NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL, verdict TEXT NOT NULL,
    why TEXT NOT NULL, by_name TEXT NOT NULL, at INTEGER NOT NULL, private INTEGER NOT NULL DEFAULT 1, shown INTEGER NOT NULL DEFAULT 0)`);
}

interface Trial { id: number; name: string; job: string; good: string | null; by_name: string; started_at: number; weeks: number; space_id: string; private: number }
const num = (v: unknown): number => Number(v);

function running(sql: BotSql): Trial | null {
  const r = sql.exec("SELECT id, name, job, good, by_name, started_at, weeks, space_id, private FROM bot_trials WHERE slot = 1").toArray()[0];
  return r ? (r as unknown as Trial) : null;
}
/** Whole days left of the week; 0 once it is over. Never more than 7, even if the clock went back. */
export function daysLeft(startedAt: number, now: number): number {
  return Math.min(TRIAL_DAYS, Math.max(0, Math.ceil((startedAt + TRIAL_DAYS * DAY - now) / DAY)));
}
const day = (n: number): string => `${n} day${n === 1 ? "" : "s"}`;
/** A private trial is named only in the Space it came from. */
const hidden = (t: { private: number; space_id: string }, where: BotTrialWhere): boolean => !!t.private && t.space_id !== where.spaceId;

const NOT_START = "This starts no bot and signs in nowhere: make the bot in its own app.";

export function botTrial(sql: BotSql, cmd: BotTrialCmd, who: BotTrialWho, where: BotTrialWhere, now: number): string {
  try {
    ensureBotTrials(sql);
    if (cmd.kind === "list") return listTrials(sql, where, now);
    if (!who.person) return "Only a person can start, end or judge a bot trial.";
    return cmd.kind === "try" ? start(sql, cmd, who, where, now) : judge(sql, cmd, who, where, now);
  } catch {
    return "Could not read the bot trials. That is not the same as none on record.";
  }
}

function start(sql: BotSql, c: Extract<BotTrialCmd, { kind: "try" }>, who: BotTrialWho, where: BotTrialWhere, now: number): string {
  const key = nameKey(c.name);
  if (!key) return "Give the bot a name with letters or numbers: `try bot <name>, for <what it should do>`.";
  if (!c.job) return "Say the one job: `try bot <name>, for <what it should do>`. One job, so the week can be judged.";
  const cur = running(sql);
  if (cur) {
    const left = daysLeft(num(cur.started_at), now), name = hidden(cur, where) ? "a private one" : `“${cur.name}”`;
    return `Not started: ${name} is still on trial, one at a time. ${left > 0 ? `${day(left)} left.` : "Its week is over and it waits for a person's verdict: `bot verdict keep|change|stop, <why>`."}`;
  }
  const stop = sql.exec("SELECT id, name, why, by_name, at, private FROM bot_verdicts WHERE key = ? AND verdict = 'stop' ORDER BY id DESC LIMIT 1", key).toArray()[0];
  if (stop) {
    const later = sql.exec("SELECT COUNT(*) n FROM bot_verdicts WHERE key = ? AND id > ?", key, stop.id).toArray()[0];
    const seen = sql.exec("SELECT shown FROM bot_verdicts WHERE id = ?", stop.id).toArray()[0];
    if (num(later?.n) === 0 && !num(seen?.shown)) {
      sql.exec("UPDATE bot_verdicts SET shown = 1 WHERE id = ?", stop.id);
      const why = num(stop.private) && !where.private ? "(private, not shown here)" : `“${stop.why}”`;
      return `Not started yet: “${stop.name}” was stopped by ${stop.by_name} on ${new Date(num(stop.at)).toISOString().slice(0, 10)}. Reason: ${why}. Read it, then send the same line again to try it anyway.`;
    }
  }
  try {
    sql.exec("INSERT INTO bot_trials (name, key, job, good, by_id, by_name, space_id, root_id, private, started_at, slot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
      c.name, key, c.job, c.good || null, who.id, clean(who.name, 60) || "someone", where.spaceId, where.rootId, where.private ? 1 : 0, now);
  } catch {
    const r = running(sql); // two starts at once: the other one got the place
    if (!r) throw new Error("not kept");
    return `Not started: ${hidden(r, where) ? "a private one" : `“${r.name}”`} was started a moment ago. One at a time. ${day(daysLeft(num(r.started_at), now))} left.`;
  }
  return `Trial kept: “${c.name}”, asked by ${clean(who.name, 60) || "someone"}, ${new Date(now).toISOString().slice(0, 10)}.\nThe one job: “${c.job}”\nA good week: ${c.good ? `“${c.good}”` : "not said. Say it in the verdict."}\nSeven days, then one question here: keep, change or stop. ${NOT_START}`;
}

function judge(sql: BotSql, c: Extract<BotTrialCmd, { kind: "verdict" }>, who: BotTrialWho, where: BotTrialWhere, now: number): string {
  if (!c.verdict) return "Say `bot verdict keep`, `change` or `stop`, then a comma and why.";
  const t = running(sql);
  if (!t) return "No bot is on trial. Nothing to judge.";
  if (hidden(t, where)) return "The trial running is private to another Space. Judge it there.";
  const why = clean(c.why, 300);
  if (!why) return "Say why: `bot verdict " + c.verdict + ", <why>`. A verdict is kept with its reason.";
  const left = daysLeft(num(t.started_at), now);
  if (c.verdict !== "stop" && left > 0) return `Too early for “${t.name}”: ${day(left)} left. Only "stop" can end a week early.`;
  const by = clean(who.name, 60) || "someone";
  sql.exec("INSERT INTO bot_verdicts (trial_id, name, key, verdict, why, by_name, at, private) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", t.id, t.name, nameKey(t.name), c.verdict, why, by, now, t.private);
  if (c.verdict === "change") {
    sql.exec("UPDATE bot_trials SET started_at = ?, weeks = weeks + 1, asked1_at = NULL, asked2_at = NULL WHERE id = ?", now, t.id);
    return `A new week starts for “${t.name}” (week ${num(t.weeks) + 1}). Change noted: “${why}”. One question here in seven days.`;
  }
  sql.exec("UPDATE bot_trials SET status = ?, slot = NULL WHERE id = ?", c.verdict === "keep" ? "kept" : "stopped", t.id);
  return c.verdict === "keep" ? `Kept: “${t.name}”. The place is free for the next bot.` : `Stopped: “${t.name}”. Reason kept: “${why}”. The place is free; if this bot comes up again, the reason is shown first.`;
}

function listTrials(sql: BotSql, where: BotTrialWhere, now: number): string {
  const t = running(sql);
  const lines: string[] = [];
  if (!t) lines.push("Running: none.");
  else if (hidden(t, where)) lines.push("Running: one private trial (not named here).");
  else {
    const left = daysLeft(num(t.started_at), now);
    lines.push(`Running: “${t.name}” (week ${num(t.weeks)}), for “${t.job}”. Asked by ${t.by_name}. ${left > 0 ? `${day(left)} left.` : "Its week is over: waiting for a verdict."}${t.good ? ` A good week: “${t.good}”.` : ""}`);
  }
  const v = sql.exec("SELECT name, verdict, why, by_name, at, private FROM bot_verdicts ORDER BY id DESC LIMIT ?", SHOWN_VERDICTS).toArray();
  if (!v.length) lines.push("Verdicts: none on record.");
  else {
    lines.push(`Last ${v.length} verdict${v.length === 1 ? "" : "s"}:`);
    for (const r of v) lines.push(num(r.private) && !where.private ? `- a private trial: ${r.verdict}` : `- “${r.name}”: ${r.verdict} (${r.by_name}, ${new Date(num(r.at)).toISOString().slice(0, 10)}): “${r.why}”`);
  }
  return lines.join("\n");
}

export interface BotQuestion { spaceId: string; rootId: string; body: string }
/**
 * The question after seven days, then once more after three. Marked before it is posted: a restart can lose one, never repeat one.
 * Never throws; "could not read" returns an empty list and the next check looks again.
 */
export function dueQuestions(sql: BotSql, now: number): BotQuestion[] {
  try {
    ensureBotTrials(sql);
    const t = sql.exec("SELECT id, name, started_at, asked1_at, asked2_at, space_id, root_id FROM bot_trials WHERE slot = 1").toArray()[0];
    if (!t) return [];
    const start = num(t.started_at);
    let n: 1 | 2;
    if (t.asked1_at == null) { if (now < start + TRIAL_DAYS * DAY) return []; n = 1; }
    else if (t.asked2_at == null) { if (now < num(t.asked1_at) + ASK_AGAIN_DAYS * DAY) return []; n = 2; }
    else return [];
    sql.exec(`UPDATE bot_trials SET ${n === 1 ? "asked1_at" : "asked2_at"} = ? WHERE id = ?`, now, t.id);
    return [{ spaceId: String(t.space_id), rootId: String(t.root_id), body: `${n === 1 ? "" : "Asking once more: "}“${t.name}” has had its week. Keep, change or stop? A person answers: \`bot verdict keep|change|stop, <why>\`.${n === 2 ? " This is the last time it asks by itself." : ""}` }];
  } catch { return []; }
}
