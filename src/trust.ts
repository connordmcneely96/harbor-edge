// Trust ladder (runway 89, part 1, #332).
//
// Each agent has one level, 1 to 4. Only a listed person raises it. Every write is one INSERT into an append-only log,
// so a level change and its history are saved together or not at all. No network and no model.
// Part 2 must pass authenticated members and team lists; this module trusts those lists.
import type { AttemptSql } from "./attempts";

export type TrustLevel = 1 | 2 | 3 | 4;
export type TrustAnswer = "yes" | "ask" | "no";
export type TrustOutcome = "worked" | "failed" | "refused";

export interface TrustMember {
  id: string;
  kind: "person" | "human" | "agent" | string;
  ownerId?: unknown;
  agentKind?: unknown;
}
/** A string in a trusted list names a person (for raising) or a team member (for lowering). */
export type TrustListEntry = string | TrustMember;

export interface TrustChange {
  from: TrustLevel;
  to: TrustLevel;
  who: string;
  when: string;
  why: string;
}
export interface TrustResult {
  ok: boolean;
  changed: boolean;
  level: TrustLevel;
  reason: string;
  duplicate?: boolean;
}

export const TRUST_LEVELS: Readonly<Record<TrustLevel, string>> = {
  1: "drafts only",
  2: "asks before each action",
  3: "routine work runs and exceptions go to a person",
  4: "scheduled, with a weekly summary",
};
export const FAILURES_TO_LOWER = 2;
export const TRUST_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
const HIDDEN_ALL = /[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}]/gu;

const isLevel = (v: unknown): v is TrustLevel => v === 1 || v === 2 || v === 3 || v === 4;

const RESTRICTED = new Set([
  "merge", "deploy", "spend", "delete",
  "send-outside", "send outside the team",
  "change-rule", "change-gate", "change a rule or a gate",
]);

/** Only exact, known action names can be allowed. Unknown actions and invalid levels answer "no". */
export function mayDo(level: unknown, action: unknown): TrustAnswer {
  if (!isLevel(level) || typeof action !== "string") return "no";
  if (action === "draft") return "yes";
  if (RESTRICTED.has(action)) return level === 1 ? "no" : "ask";
  if (action === "routine") return level === 1 ? "no" : level === 2 ? "ask" : "yes";
  if (action === "exception") return level === 1 ? "no" : "ask";
  if (action === "scheduled") return level === 1 ? "no" : level === 4 ? "yes" : "ask";
  return "no";
}

function nameOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.normalize("NFC").trim();
  if (!s || s.length > 200 || HIDDEN.test(s)) return null;
  return s;
}
/** Used only to refuse: look-alike spellings of the same name must not get around a refusal. */
function fold(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(HIDDEN_ALL, "");
}
function reasonOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s || s.length > 1000 || !s.replace(HIDDEN_ALL, "")) return null;
  return s;
}

type Actor = { id: string; kind: string; agent: boolean };
function actorOf(v: unknown): Actor | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const m = v as Record<string, unknown>;
  const id = nameOf(m.id);
  if (!id) return null;
  const kind = typeof m.kind === "string" ? m.kind : "";
  const agent = kind === "agent" || Boolean(m.ownerId) || Boolean(m.agentKind);
  return { id, kind, agent };
}
const person = (a: Actor | null): a is Actor => !!a && !a.agent && (a.kind === "person" || a.kind === "human");
const teamMember = (a: Actor | null): a is Actor =>
  !!a && (a.kind === "person" || a.kind === "human" || a.kind === "agent");

type Row = Record<string, unknown>;
type State = { version: number; level: TrustLevel; corrupt: boolean };
type Entry = {
  type: "raise" | "lower" | "auto-lower" | "result";
  to: TrustLevel;
  who: string;
  why: string;
  work?: string;
  outcome?: TrustOutcome;
  streak?: number;
  eventId?: string;
};

export function trustLadder(sql: AttemptSql, clock: () => number = () => Date.now()) {
  sql.exec(`CREATE TABLE IF NOT EXISTS trust_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    agent TEXT NOT NULL,
    agent_key TEXT NOT NULL,
    version INTEGER NOT NULL,
    type TEXT NOT NULL,
    from_level INTEGER NOT NULL,
    to_level INTEGER NOT NULL,
    who TEXT NOT NULL,
    at INTEGER NOT NULL,
    why TEXT NOT NULL,
    work TEXT,
    outcome TEXT,
    streak INTEGER NOT NULL DEFAULT 0,
    event_id TEXT,
    UNIQUE(agent, version),
    UNIQUE(agent, event_id)
  )`);
  sql.exec("CREATE INDEX IF NOT EXISTS trust_events_agent_key ON trust_events(agent_key)");

  const rows = (q: string, ...a: unknown[]): Row[] => sql.exec(q, ...a).toArray();

  function state(agent: string): State {
    const r = rows("SELECT version, to_level FROM trust_events WHERE agent = ? ORDER BY version DESC LIMIT 1", agent)[0];
    if (!r) return { version: 0, level: 1, corrupt: false };
    const level = r.to_level;
    return isLevel(level)
      ? { version: Number(r.version), level, corrupt: false }
      : { version: Number(r.version), level: 1, corrupt: true };
  }

  function time(): number | null {
    const t = clock();
    if (typeof t !== "number" || !Number.isSafeInteger(t) || t < 0 || t > 8_640_000_000_000_000) return null;
    return t;
  }

  function refuse(agent: string | null, reason: string): TrustResult {
    return { ok: false, changed: false, level: agent ? state(agent).level : 1, reason };
  }

  /** One statement saves the new level, the failure count and the history. A stale version writes nothing. */
  function append(agent: string, before: State, e: Entry, at: number): boolean {
    try {
      sql.exec(
        `INSERT INTO trust_events
          (agent, agent_key, version, type, from_level, to_level, who, at, why, work, outcome, streak, event_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        agent, fold(agent), before.version + 1, e.type, before.level, e.to, e.who, at, e.why,
        e.work ?? null, e.outcome ?? null, e.streak ?? 0, e.eventId ?? null,
      );
      return true;
    } catch (err) {
      // Cloudflare and Node word constraint errors differently; a changed version means another write won.
      if (state(agent).version !== before.version) return false;
      throw err;
    }
  }

  function saved(before: State, e: Entry): TrustResult {
    return { ok: true, changed: e.to !== before.level, level: e.to, reason: e.why };
  }

  function level(agent: string): TrustLevel {
    const a = nameOf(agent);
    return a ? state(a).level : 1;
  }

  function raise(agent: string, to: TrustLevel, by: TrustMember, why: string, allowed: readonly TrustListEntry[]): TrustResult {
    const a = nameOf(agent);
    if (!a) return refuse(null, "a valid agent name is required");
    const actor = actorOf(by);
    if (!person(actor)) return refuse(a, "only a person can raise an agent");
    if (fold(actor.id) === fold(a)) return refuse(a, "an agent cannot raise itself");
    if (!Array.isArray(allowed) || allowed.length === 0) return refuse(a, "nobody is allowed to raise agents");

    let listed = false;
    for (const entry of allowed) {
      if (typeof entry === "string") {
        if (nameOf(entry) === actor.id) listed = true;
        continue;
      }
      const m = actorOf(entry);
      if (!m) continue;
      if (fold(m.id) === fold(actor.id) && !person(m)) return refuse(a, "only a person can raise an agent");
      if (m.id === actor.id && person(m)) listed = true;
    }
    if (!listed) return refuse(a, "this person is not on the allowed list");
    if (rows("SELECT 1 AS n FROM trust_events WHERE agent_key = ? LIMIT 1", fold(actor.id)).length) {
      return refuse(a, "an agent cannot raise itself or another agent");
    }

    const reason = reasonOf(why);
    if (!reason) return refuse(a, "a reason of 1 to 1000 characters is required");
    const before = state(a);
    if (before.corrupt) return refuse(a, "the stored level cannot be read");
    if (!isLevel(to)) return refuse(a, "the level must be 1, 2, 3 or 4");
    if (to !== before.level + 1) return refuse(a, "an agent can be raised only one step at a time");
    const at = time();
    if (at === null) return refuse(a, "the clock cannot be read");
    const e: Entry = { type: "raise", to, who: actor.id, why: reason };
    if (!append(a, before, e, at)) return refuse(a, "the level changed at the same time; nothing was raised");
    return saved(before, e);
  }

  function lower(
    agent: string,
    to: TrustLevel,
    by: TrustMember,
    why: string | null | undefined,
    team: readonly TrustListEntry[],
  ): TrustResult {
    const a = nameOf(agent);
    if (!a) return refuse(null, "a valid agent name is required");
    const actor = actorOf(by);
    if (!teamMember(actor)) return refuse(a, "only a team member can lower an agent");
    if (!Array.isArray(team)) return refuse(a, "only a team member can lower an agent");
    const listed = team.some((entry) => {
      if (typeof entry === "string") return nameOf(entry) === actor.id;
      const m = actorOf(entry);
      return teamMember(m) && m.id === actor.id;
    });
    if (!listed) return refuse(a, "only a team member can lower an agent");

    let reason: string | null;
    if (why === undefined || why === null || (typeof why === "string" && !why.replace(HIDDEN_ALL, ""))) {
      reason = "lowered by a team member; no reason given";
    } else {
      reason = reasonOf(why);
    }
    if (!reason) return refuse(a, "the reason must be text of at most 1000 characters");
    if (!isLevel(to)) return refuse(a, "the level must be 1, 2, 3 or 4");

    for (let tries = 0; tries < 5; tries++) {
      const before = state(a);
      if (before.corrupt) return refuse(a, "the stored level cannot be read");
      if (to >= before.level) return refuse(a, "lowering must go to a lower level");
      const at = time();
      if (at === null) return refuse(a, "the clock cannot be read");
      const e: Entry = { type: "lower", to, who: actor.id, why: reason };
      if (append(a, before, e, at)) return saved(before, e);
    }
    return refuse(a, "the level changed at the same time; try again");
  }

  /**
   * Record one finished piece of work. Two failed or refused results in a row for the same kind lower the agent one step.
   * eventId is optional; the same eventId for the same agent is counted once.
   */
  function recordResult(agent: string, work: string, outcome: TrustOutcome, eventId?: string): TrustResult {
    const a = nameOf(agent);
    if (!a) return refuse(null, "a valid agent name is required");
    const rawWork = nameOf(work);
    if (!rawWork) return refuse(a, "a valid kind of work is required");
    const kind = rawWork.normalize("NFKC").toLowerCase();
    if (outcome !== "worked" && outcome !== "failed" && outcome !== "refused") {
      return refuse(a, "the result must be worked, failed or refused");
    }
    let id: string | undefined;
    if (eventId !== undefined) {
      const n = nameOf(eventId);
      if (!n) return refuse(a, "a valid event id is required");
      id = n;
    }

    for (let tries = 0; tries < 5; tries++) {
      const before = state(a);
      if (id !== undefined) {
        const old = rows("SELECT work, outcome FROM trust_events WHERE agent = ? AND event_id = ?", a, id)[0];
        if (old) {
          if (old.work !== kind || old.outcome !== outcome) {
            return refuse(a, "this event id was already used for a different result");
          }
          return { ok: true, changed: false, level: before.level, reason: "this result was already recorded", duplicate: true };
        }
      }
      if (before.corrupt) return refuse(a, "the stored level cannot be read");
      const at = time();
      if (at === null) return refuse(a, "the clock cannot be read");

      // Every change of level starts the counts again for every kind of work.
      const last = rows(
        "SELECT streak FROM trust_events " +
        "WHERE agent = ? AND type = 'result' AND work = ? " +
        "AND version > COALESCE((SELECT MAX(version) FROM trust_events " +
        "WHERE agent = ? AND type IN ('raise', 'lower', 'auto-lower')), 0) " +
        "ORDER BY version DESC LIMIT 1",
        a, kind, a,
      )[0];
      const previous = last ? Number(last.streak) : 0;
      const streak = outcome === "worked" ? 0 : (Number.isFinite(previous) && previous >= 0 ? previous : 1) + 1;
      let e: Entry = { type: "result", to: before.level, who: "Harbor", why: "", work: kind, outcome, streak, eventId: id };
      if (streak >= FAILURES_TO_LOWER) {
        if (before.level > 1) {
          e = {
            ...e,
            type: "auto-lower",
            to: (before.level - 1) as TrustLevel,
            why: "Two failed or refused results in a row on the same kind of work: " + kind,
            streak: 0,
          };
        } else {
          e.streak = 0;
        }
      }
      if (append(a, before, e, at)) return saved(before, e);
    }
    return refuse(a, "the level changed at the same time; try again");
  }

  const changeOf = (r: Row): TrustChange => ({
    from: r.from_level as TrustLevel,
    to: r.to_level as TrustLevel,
    who: String(r.who),
    when: new Date(Number(r.at)).toISOString(),
    why: String(r.why),
  });

  /** Every change of level, oldest first, in the order it was saved. */
  function history(agent: string): TrustChange[] {
    const a = nameOf(agent);
    if (!a) return [];
    return rows(
      "SELECT from_level, to_level, who, at, why FROM trust_events WHERE agent = ? AND from_level <> to_level ORDER BY version",
      a,
    ).map(changeOf);
  }

  /** Results and changes after seven days before now, up to and including now. */
  function weeklySummary(agent: string) {
    const a = nameOf(agent);
    const end = time();
    if (end === null) throw new Error("the clock cannot be read");
    const start = end - TRUST_WEEK_MS;
    const list = a
      ? rows("SELECT * FROM trust_events WHERE agent = ? AND at > ? AND at <= ? ORDER BY version", a, start, end)
      : [];
    return {
      level: a ? state(a).level : (1 as TrustLevel),
      worked: list.filter((r) => r.outcome === "worked").length,
      failed: list.filter((r) => r.outcome === "failed").length,
      refused: list.filter((r) => r.outcome === "refused").length,
      changes: list.filter((r) => r.from_level !== r.to_level).map(changeOf),
    };
  }

  /** The same decision as mayDo, for the agent's stored level. */
  function agentMayDo(agent: string, action: unknown): TrustAnswer {
    const a = nameOf(agent);
    return a ? mayDo(state(a).level, action) : "no";
  }

  return { level, raise, lower, recordResult, history, weeklySummary, agentMayDo };
}
