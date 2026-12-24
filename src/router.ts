/**
 * T09 (runway 57) · The router: a task's kind picks the engine, and each result adds one scoreboard row.
 *
 * The table is ROUTING_TABLE in src/sprint-autopilot.ts; there is no second one. A task with no kind, or a kind nobody
 * owns, goes to a person. No engine checks its own build. Pure: no network, no storage, no model, no clock read.
 */
import { SEATED_ENGINES, TAG_TO_ROLE, preferredOwner, type ClaimRole, type EngineId, type TaskKind } from "./sprint-autopilot";
import { TASK_KINDS, type TaskKindName, type TaskRecord } from "./task-shape";

export const ROUTER_VERSION = "router-v1";

export type Route =
  | { to: "engine"; engine: EngineId; role: ClaimRole; reason: string }
  | { to: "person"; reason: string };

const isKind = (v: unknown): v is TaskKindName => typeof v === "string" && (TASK_KINDS as readonly string[]).includes(v);

/** One task, one owner. `builtBy` is the engine whose work a `check` task checks. */
export function routeTask(task: Pick<TaskRecord, "kind" | "lane">, builtBy?: EngineId): Route {
  if (!isKind(task.kind)) return { to: "person", reason: task.kind ? `unknown kind ${JSON.stringify(task.kind)}` : "no kind given" };
  const kind: TaskKind = task.kind;
  const engine = preferredOwner(kind);
  if (kind === "check" && builtBy === engine) return { to: "person", reason: `${engine} built it, so ${engine} can't check it` };
  const seat = SEATED_ENGINES.find((s) => s.id === engine);
  if (task.lane && !seat?.lanes.includes(task.lane)) return { to: "person", reason: `${engine} has no ${task.lane} lane` };
  return { to: "engine", engine, role: TAG_TO_ROLE[kind], reason: `${kind} goes to ${engine}` };
}

// ── Scoreboard ──────────────────────────────────────────────────────────────

/** merged = as returned; reworked = merged after someone fixed it; dropped = never merged. */
export const RESULTS = ["merged", "reworked", "dropped"] as const;
export type Result = (typeof RESULTS)[number];

export interface ScoreRow { taskId: string; engine: EngineId; kind: TaskKindName; result: Result; at: string }

/** Add one result. A task has one row: a later result replaces the earlier one, so a repeated webhook adds nothing. */
export function addResult(rows: readonly ScoreRow[], row: ScoreRow): ScoreRow[] {
  if (!row.taskId.trim()) throw new Error("a scoreboard row needs a task id");
  if (!isKind(row.kind)) throw new Error(`unknown kind ${JSON.stringify(row.kind)}`);
  if (!RESULTS.includes(row.result)) throw new Error(`unknown result ${JSON.stringify(row.result)}`);
  if (!SEATED_ENGINES.some((s) => s.id === row.engine)) throw new Error(`unknown engine ${JSON.stringify(row.engine)}`);
  return [...rows.filter((r) => r.taskId !== row.taskId), row];
}

export interface Score { engine: EngineId; kind: TaskKindName; merged: number; reworked: number; dropped: number; total: number }

/** Counts per engine and kind, in table order. Only pairs that have a result appear. */
export function scoreboard(rows: readonly ScoreRow[]): Score[] {
  return SEATED_ENGINES.flatMap(({ id: engine }) => TASK_KINDS.flatMap((kind) => {
    const mine = rows.filter((r) => r.engine === engine && r.kind === kind);
    const n = (result: Result) => mine.filter((r) => r.result === result).length;
    return mine.length ? [{ engine, kind, merged: n("merged"), reworked: n("reworked"), dropped: n("dropped"), total: mine.length }] : [];
  }));
}
