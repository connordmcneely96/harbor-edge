// Runway 137, part 1: an issue becomes a pull request along fixed steps. Pure: no network, no model,
// no clock (the caller passes `at`). Nothing in Harbor calls this yet. State is plain JSON, so it
// survives a restart.

export const STEPS = ["filed", "claimed", "building", "returned", "pull request open", "checks green", "approved", "merged"] as const;
export type Step = (typeof STEPS)[number] | "blocked" | "dropped";
export type Actor = { kind: "person" | "agent"; name: string };
export type BuildEvent = { id: string; type: string; at: number; actor: Actor; commit?: string };
export type Entry = { step: Step; at: number; by: Actor };
export type BuildState = {
  step: Step;
  /** Where "blocked" came from. */
  from?: Step;
  /** The commit the pull request is at now. */
  commit?: string;
  /** The commit an approval was given for. */
  approved?: string;
  log: Entry[];
  /** Event ids already applied, with their type. An array on purpose: any id is safe. */
  seen: [string, string][];
};
export type Next = { ok: true; state: BuildState; changed: boolean } | { ok: false; step: Step; reason: string };

const PERSON_ONLY = new Set(["approve", "merge"]);
// type -> the step it reaches. `commit` and the side exits are handled apart.
const GOES: Record<string, Step> = { claim: "claimed", build: "building", return: "returned", open_pr: "pull request open", checks_green: "checks green", approve: "approved", merge: "merged" };
const rank = (s: Step) => (STEPS as readonly string[]).indexOf(s);

export function start(at: number, actor: Actor): BuildState {
  return { step: "filed", log: [{ step: "filed", at, by: { ...actor } }], seen: [] };
}

export function history(state: BuildState): Entry[] {
  return state.log.map((e) => ({ step: e.step, at: e.at, by: { ...e.by } }));
}

const refuse = (s: BuildState, reason: string): Next => ({ ok: false, step: s.step, reason });
const same = (s: BuildState): Next => ({ ok: true, state: s, changed: false });

function move(s: BuildState, e: BuildEvent, step: Step, patch: Partial<BuildState> = {}): Next {
  const state: BuildState = { ...s, ...patch, step, log: [...s.log, { step, at: e.at, by: { ...e.actor } }], seen: [...s.seen, [e.id, e.type]] };
  if (step !== "blocked") delete state.from;
  return { ok: true, state, changed: true };
}

export function next(state: BuildState, event: BuildEvent): Next {
  const e = event as Partial<BuildEvent> | null;
  if (!e || typeof e !== "object") return refuse(state, "no event");
  if (typeof e.id !== "string" || !e.id) return refuse(state, "event has no id");
  if (typeof e.type !== "string") return refuse(state, "event has no type");
  if (typeof e.at !== "number" || !Number.isFinite(e.at) || e.at < 0) return refuse(state, "event time is not a usable number");
  const a = e.actor;
  if (!a || (a.kind !== "person" && a.kind !== "agent") || typeof a.name !== "string" || !a.name) return refuse(state, "event has no actor (person or agent, with a name)");
  if (e.commit !== undefined && (typeof e.commit !== "string" || !e.commit)) return refuse(state, "commit is empty or not text");
  const ev = e as BuildEvent;
  const known = ev.type in GOES && Object.hasOwn(GOES, ev.type);
  if (!known && !["commit", "block", "unblock", "drop"].includes(ev.type)) return refuse(state, `unknown event "${ev.type.slice(0, 40)}"`);
  // Who comes first: the text of an event never counts, only the actor's kind.
  if (PERSON_ONLY.has(ev.type) && a.kind !== "person") return refuse(state, `only a person can ${ev.type}; an agent cannot`);
  const prior = state.seen.find(([id]) => id === ev.id);
  if (prior) return prior[1] === ev.type ? same(state) : refuse(state, `id "${ev.id.slice(0, 40)}" was already used for "${prior[1]}"`);

  const at = state.step;
  if (at === "dropped") return refuse(state, "dropped: nothing moves it");
  if (ev.type === "drop") return at === "merged" ? refuse(state, "already merged; cannot drop") : move(state, ev, "dropped");
  if (ev.type === "block") return at === "blocked" ? same(state) : at === "merged" ? same(state) : move(state, ev, "blocked", { from: at });
  if (ev.type === "unblock") return at === "blocked" ? move(state, ev, state.from ?? "filed") : same(state);
  if (at === "blocked") return refuse(state, `blocked (was ${state.from}); unblock first`);

  if (ev.type === "commit") {
    if (!ev.commit) return refuse(state, "a commit event needs the commit");
    if (at === "merged" || rank(at) < rank("pull request open")) return refuse(state, `${at}: no open pull request to add a commit to`);
    if (ev.commit === state.commit) return same(state);
    // A new commit takes the approval away and goes back to checks.
    const gone = { ...state, commit: ev.commit };
    delete gone.approved;
    return move(gone, ev, "pull request open", { commit: ev.commit });
  }

  const to = GOES[ev.type]!;
  if (rank(to) <= rank(at)) return same(state); // late or repeated: never backward
  if (rank(to) > rank(at) + 1) return refuse(state, `on "${at}": "${STEPS[rank(to) - 1]}" is missing before "${to}"`);
  if (to === "pull request open") return ev.commit ? move(state, ev, to, { commit: ev.commit }) : refuse(state, `on "${at}": pull request needs its commit`);
  if (to === "checks green" || to === "approved") {
    if (!ev.commit) return refuse(state, `on "${at}": "${to}" needs the commit it is for`);
    if (ev.commit !== state.commit) return refuse(state, `on "${at}": "${to}" is for ${ev.commit.slice(0, 40)}, the pull request is at ${state.commit}`);
    return move(state, ev, to, to === "approved" ? { approved: ev.commit } : {});
  }
  if (to === "merged" && (!state.approved || state.approved !== state.commit)) return refuse(state, `on "${at}": no approval for the current commit`);
  return move(state, ev, to);
}
