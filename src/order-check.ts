// Order check (runway 188, part 2): before a build starts, code reads the order. docs/crew/task-route.md says the route;
// this checks four steps of it. Pure code, no model. It refuses, waits or tells. It never merges, deploys or blocks a pull request.
// Three different answers are kept apart everywhere: "could not read" (GitHub), "not on record" (null), "nothing found" ([]).

export interface Entry { path: string; isNew: boolean }
export interface Parsed {
  goal: string | null;
  may: Entry[] | null;
  mayNot: string[] | null;
  proof: string | null;
  /** [] is "Depends on: none"; null is not written. */
  depends: number[] | null;
  /** Written, but neither "none" nor issue numbers. */
  dependsBad: boolean;
}

const norm = (p: string): string => p.trim().replace(/^\.\//, "").replace(/[\u0000-\u001f\u007f]/g, "");
const section = (t: string, name: string): string | null => {
  const m = new RegExp(`^#{1,4}[ \\t]*${name}[^\\n]*\\n([\\s\\S]*?)(?=^#{1,4}[ \\t]|^---|(?![\\s\\S]))`, "im").exec(t);
  const s = m?.[1]?.trim();
  return s ? s : null;
};
const paths = (s: string): Entry[] => [...s.matchAll(/`([^`\n]+)`([ \t]*\(new\))?/gi)].map((m) => ({ path: norm(m[1]!), isNew: !!m[2] })).filter((e) => e.path && !/\s(?:copies|only)\b/.test(e.path));

/** The parts of an order. A part that is not there is null, never an empty answer. */
export function parseOrder(body: unknown): Parsed {
  const t = typeof body === "string" ? body.replace(/\r\n/g, "\n") : "";
  const goal = /\*\*Goal:\*\*[ \t]*([^\n]+)/i.exec(t)?.[1]?.trim() || null;
  const may = section(t, "Files you may touch");
  const mayNot = section(t, "Files you may not touch");
  const proof = section(t, "Proof");
  const dep = /^[ \t]*Depends on:[ \t]*([^\n]*)$/im.exec(t);
  let depends: number[] | null = null, dependsBad = false;
  if (dep) {
    const v = dep[1]!.trim();
    const nums = [...v.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    if (/^none\b/i.test(v)) depends = [];
    else if (nums.length) depends = nums;
    else dependsBad = true;
  }
  return { goal, may: may ? paths(may) : null, mayNot: mayNot ? mayNot.split("\n").map((l) => l.trim()).filter(Boolean) : null, proof, depends, dependsBad };
}

/** Orders written before this check have none of the parts at all (Harbor's own card issues): they keep working. */
export const isLegacy = (p: Parsed): boolean => !p.goal && !p.may && !p.mayNot && !p.proof && !p.depends && !p.dependsBad;

/** What is missing, in words. [] = complete. */
export function missingParts(p: Parsed): string[] {
  const out: string[] = [];
  if (!p.goal) out.push("a goal (a line that starts `**Goal:**`)");
  if (!p.may || !p.may.length) out.push("the files it may touch (a `Files you may touch` part that names files in backticks)");
  if (!p.mayNot) out.push("the files it may not touch (a `Files you may not touch` part)");
  if (!p.proof) out.push("a proof (a `Proof` part)");
  if (!p.depends) out.push(p.dependsBad ? "`Depends on:` must say `none` or issue numbers like `#12`" : "a `Depends on:` line (`none` if nothing)");
  return out;
}

/** Whether a listed file covers a changed one: the same path, or a listed folder ("src/x/"). */
const covers = (listed: string, file: string): boolean => listed === file || (listed.endsWith("/") && file.startsWith(listed));
const touching = (a: string, b: string): boolean => covers(a, b) || covers(b, a);

export interface Overlap { shared: string[]; bothMake: string[] }
/** Files two orders both want. Both listing one as "(new)" means both would make it. */
export function overlap(a: Entry[], b: Entry[]): Overlap {
  const shared = new Set<string>(), bothMake = new Set<string>();
  for (const x of a) for (const y of b) {
    if (!touching(x.path, y.path)) continue;
    shared.add(x.path.length >= y.path.length ? x.path : y.path);
    if (x.isNew && y.isNew && x.path === y.path) bothMake.add(x.path);
  }
  return { shared: [...shared].sort(), bothMake: [...bothMake].sort() };
}

/** Changed files the order does not list. `setup.sh` (copies) and listed "(new)" files are fine. null = no list on record. */
export function strayFiles(listed: Entry[] | null, changed: unknown): string[] | null {
  if (!listed || !listed.length) return null;
  const files = (Array.isArray(changed) ? changed : []).map((f) => norm(typeof f === "string" ? f : String((f as { filename?: unknown })?.filename ?? ""))).filter(Boolean);
  return [...new Set(files.filter((f) => f !== "setup.sh" && !listed.some((e) => covers(e.path, f))))].sort();
}

export interface Try { agent: string; at: number; outcome: string; why: string }
const fault = (why: string) => why.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
const UNCOMPARABLE = /^(?:details kept in its own thread|no reason written|)$/;
/** The two newest failed tries that failed the same way, or null. A private task's reason is not kept, so it is never "the same". */
export function sameFault(tries: Try[]): [Try, Try] | null {
  const failed = tries.filter((t) => t.outcome === "failed" && !UNCOMPARABLE.test(t.why.trim().toLowerCase())).sort((a, b) => b.at - a.at);
  for (let i = 0; i < failed.length; i++) for (let j = i + 1; j < failed.length; j++) if (fault(failed[i]!.why) === fault(failed[j]!.why)) return [failed[i]!, failed[j]!];
  return null;
}

// ── words ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const plain = (v: unknown, max = 120) => String(v ?? "").replace(/[\u0000-\u001f\u007f`@<>\[\]|*]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const list = (f: string[]) => f.slice(0, 15).map((x) => `\`${plain(x, 100)}\``).join(", ") + (f.length > 15 ? ` and ${f.length - 15} more` : "");
export const MARK = "🧭 Order check";
export const refusedText = (missing: string[]) => `${MARK}: not started. The order is missing:\n${missing.map((m) => `- ${m}`).join("\n")}\nAdd it, then put the \`ready\` label back. Nothing was built.`;
export const unreadText = () => `${MARK}: could not read GitHub, so this order was not started. Harbor tries again later. (This says nothing about the order itself.)`;
export const overlapText = (other: number, shared: string[]) => `${MARK}: #${other} is also running and wants ${list(shared)}. Both go on; the branches are joined afterwards. Nothing stopped.`;
export const waitText = (other: number, made: string[]) => `${MARK}: waits. #${other} makes the same new file: ${list(made)}. This order starts when #${other} is done.`;
export const strayText = (files: string[]) => `${MARK}: this pull request changes files its order does not list: ${list(files)}. Nothing is blocked; a person reads it.`;
export const faultText = (a: Try, b: Try) => {
  const day = (t: Try) => new Date(t.at).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  return `${MARK}: two tries failed the same way, so a person takes over.\n- ${day(a)} · ${plain(a.agent, 24)} · ${plain(a.why)}\n- ${day(b)} · ${plain(b.agent, 24)} · ${plain(b.why)}`;
};

// ── the flow, with every outside call passed in ─────────────────────────────────────────────────────────────────────
export interface OrderIO {
  /** GitHub. Throws when the answer can't be read. */
  gh(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<unknown>;
  get(key: string): Promise<unknown>;
  put(key: string, v: unknown): Promise<void>;
  del(key: string): Promise<void>;
  tries(repo: string, issue: number): Try[];
}
type Issue = { number: number; body?: unknown; labels?: unknown; state?: string; pull_request?: unknown };
const labelsOf = (i: Issue): string[] => (Array.isArray(i.labels) ? i.labels : []).map((l: any) => String(l?.name ?? l).toLowerCase());

export type Outcome = "go" | "legacy" | "not a train order" | "refused" | "waits" | "could not read" | "busy" | "closed";
const busy = new Set<string>();

async function running(io: OrderIO, repo: string): Promise<Issue[]> {
  const out = new Map<number, Issue>();
  for (const label of ["ready", "building"]) for (let page = 1; ; page++) {
    const got = await io.gh("GET", `/repos/${repo}/issues?state=open&labels=train,${label}&per_page=100&page=${page}`);
    if (!Array.isArray(got)) throw new Error("issues not readable");
    for (const i of got as Issue[]) if (i && !i.pull_request && Number.isInteger(i.number)) out.set(i.number, i);
    if (got.length < 100) break;
    if (page >= 5) throw new Error("too many to read"); // not all read: not "nothing else is running"
  }
  return [...out.values()];
}

const say = async (io: OrderIO, repo: string, n: number, text: string): Promise<void> => {
  const key = `ordercheck:said:${repo.toLowerCase()}#${n}`;
  if ((await io.get(key)) === text) return; // the same words once
  await io.put(key, text); // before the post, so two events at once say it once
  try { await io.gh("POST", `/repos/${repo}/issues/${n}/comments`, { body: text }); } catch (err) { await io.del(key); throw err; }
};
const pendingKey = (repo: string) => `ordercheck:pending:${repo.toLowerCase()}`;
const pending = async (io: OrderIO, repo: string): Promise<number[]> => { const v = await io.get(pendingKey(repo)); return Array.isArray(v) ? v.filter((x) => Number.isInteger(x)) : []; };
const setPending = async (io: OrderIO, repo: string, n: number, on: boolean) => {
  const cur = await pending(io, repo);
  const next = on ? [...new Set([...cur, n])].slice(-50) : cur.filter((x) => x !== n);
  if (next.length !== cur.length || next.some((x, i) => x !== cur[i])) await io.put(pendingKey(repo), next);
};
const takeReadyOff = async (io: OrderIO, repo: string, n: number) => { try { await io.gh("DELETE", `/repos/${repo}/issues/${n}/labels/ready`); } catch { /* already off, or tried again later */ } };

/**
 * An issue got `ready`, or a waiting order is looked at again. Never throws.
 * go / legacy: nothing said, the train starts it. refused / waits / could not read: `ready` comes off, one comment, tried again later.
 */
export async function checkReady(io: OrderIO, repo: string, n: number): Promise<Outcome> {
  const at = `${repo.toLowerCase()}#${n}`;
  if (busy.has(at)) return "busy";
  busy.add(at);
  try {
    let issue: Issue, others: Issue[];
    try {
      issue = (await io.gh("GET", `/repos/${repo}/issues/${n}`)) as Issue;
      if (!issue || issue.number !== n) throw new Error("issue not readable");
      if (issue.state === "closed") { await setPending(io, repo, n, false); return "closed"; }
      if (!labelsOf(issue).includes("train")) return "not a train order";
      others = (await running(io, repo)).filter((i) => i.number !== n);
    } catch {
      await setPending(io, repo, n, true);
      await takeReadyOff(io, repo, n);
      await say(io, repo, n, unreadText()).catch(() => {});
      return "could not read";
    }
    const me = parseOrder(issue.body);
    const body = typeof issue.body === "string" ? issue.body.trim() : "";
    if (body && isLegacy(me)) { await setPending(io, repo, n, false); return "legacy"; }
    const missing = missingParts(me);
    if (missing.length) {
      await setPending(io, repo, n, true);
      await takeReadyOff(io, repo, n);
      await say(io, repo, n, refusedText(missing));
      return "refused";
    }
    const told: string[] = [];
    for (const o of others) {
      const theirs = parseOrder(o.body);
      if (!theirs.may) continue; // no list on record: nothing to compare, never a guess
      const ov = overlap(me.may!, theirs.may);
      if (!ov.shared.length) continue;
      if (ov.bothMake.length && n > o.number) { // two that make one file: the newer waits
        await setPending(io, repo, n, true);
        await takeReadyOff(io, repo, n);
        await say(io, repo, n, waitText(o.number, ov.bothMake));
        return "waits";
      }
      if (n > o.number) told.push(overlapText(o.number, ov.shared)); // the newer one is told; the older one goes on
    }
    await setPending(io, repo, n, false);
    await io.del(`ordercheck:said:${at}`);
    if (told.length) await say(io, repo, n, told.join("\n")).catch(() => {});
    return "go";
  } finally { busy.delete(at); }
}

/** The half-hourly watch: orders that were held come back when what held them is gone. `ready` returns only to an issue this check took it from. */
export async function retryHeld(io: OrderIO, repo: string): Promise<string[]> {
  const done: string[] = [];
  for (const n of (await pending(io, repo)).slice(0, 20)) {
    try {
      const was = (await io.gh("GET", `/repos/${repo}/issues/${n}`)) as Issue;
      if (was?.number !== n) continue;
      const out = await checkReady(io, repo, n);
      if ((out === "go" || out === "legacy") && !labelsOf(was).includes("ready") && !labelsOf(was).includes("building") && !labelsOf(was).includes("needs-human")) {
        await io.gh("POST", `/repos/${repo}/issues/${n}/labels`, { labels: ["ready"] });
      }
      done.push(`#${n}: ${out}`);
    } catch { /* next time */ }
  }
  return done;
}

/** A pull request: one line when it changes files its order does not list. Advice only. Never throws. */
export async function checkPull(io: OrderIO, repo: string, pr: { number: number; body?: string | null }, issueNo: number): Promise<string> {
  try {
    if (!Number.isInteger(issueNo) || issueNo < 1) return "no order";
    const issue = (await io.gh("GET", `/repos/${repo}/issues/${issueNo}`)) as Issue;
    if (!issue || issue.number !== issueNo) return "could not read";
    const listed = parseOrder(issue.body).may;
    const files: string[] = [];
    for (let page = 1; page <= 10; page++) {
      const got = await io.gh("GET", `/repos/${repo}/pulls/${pr.number}/files?per_page=100&page=${page}`);
      if (!Array.isArray(got)) return "could not read";
      files.push(...got.map((f: any) => String(f?.filename ?? "")));
      if (got.length < 100) break;
      if (page === 10) return "could not read";
    }
    const stray = strayFiles(listed, files);
    if (stray === null) return "no list on record";
    if (!stray.length) return "fine";
    await say(io, repo, pr.number, strayText(stray));
    return "told";
  } catch { return "could not read"; }
}

/** Two failed tries with the same fault: a person, with both named. Uses the attempt log (src/attempts.ts). Never throws. */
export async function checkFaults(io: OrderIO, repo: string, n: number): Promise<string> {
  try {
    const pair = sameFault(io.tries(repo, n));
    if (!pair) return "no repeat";
    const key = `ordercheck:fault:${repo.toLowerCase()}#${n}:${pair[0].at}:${pair[1].at}`;
    if (await io.get(key)) return "already told";
    await io.put(key, Date.now());
    try {
      await io.gh("POST", `/repos/${repo}/issues/${n}/comments`, { body: faultText(pair[0], pair[1]) });
      await io.gh("POST", `/repos/${repo}/issues/${n}/labels`, { labels: ["needs-human"] });
    } catch (err) { await io.del(key); throw err; }
    await takeReadyOff(io, repo, n);
    return "a person";
  } catch { return "could not read"; }
}
