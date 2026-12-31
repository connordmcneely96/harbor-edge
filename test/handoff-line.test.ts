// #345 (runway 204, part 1): one-line hand-off with a real blocked state.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  writeLine, readLine, whoHolds, keepRuledOut,
  COULD_NOT_READ, NOBODY, TWO_AT_ONCE, DONE_NO_LINK_NOTE, RULED_OUT_MAX,
} from "../src/handoff-line.ts";

const LINK = "https://github.com/connordmcneely96/harbor-edge/issues/345";

function line(input: Parameters<typeof writeLine>[0]): string {
  const w = writeLine(input);
  assert.equal(w.ok, true, w.ok ? "" : w.refused);
  return (w as { ok: true; line: string }).line;
}

function fields(text: string) {
  const r = readLine(text);
  assert.equal(r.ok, true, `could not read: ${text}`);
  return r as Extract<typeof r, { ok: true }>;
}

// ---- Proof ----

test("proof: write then read gives the same fields", () => {
  const input = {
    task: "harbor-edge#345", state: "working", link: LINK, next: "write the tests",
    by: "Grok", file: "src/handoff-line.ts", at: "2026-12-30T20:55:00Z",
    ruledOut: [{ tried: "split on |", why: "a field can hold |" }],
  };
  const r = fields(line(input));
  assert.deepEqual(
    { task: r.task, state: r.state, link: r.link, next: r.next, by: r.by, file: r.file, at: r.at, ruledOut: r.ruledOut },
    { task: input.task, state: "working", link: LINK, next: input.next, by: "Grok", file: input.file, at: input.at, ruledOut: input.ruledOut },
  );
  assert.equal(r.note, undefined);
  assert.equal(line(input).includes("\n"), false, "one line");
});

test("proof: write then read gives the same fields with odd characters and other languages", () => {
  const odd = [
    'pipe | and equals = and quotes " and \\ backslash',
    "日本語のタスク — العربية — עברית — हिन्दी",
    "emoji ⚓🚀 and combining é",
    "tab\there and newline\nhere",
    "<b>@everyone</b> `code` [link](x) #345",
    "zero​width ‮right-to-left",
  ];
  for (const s of odd) {
    const w = line({ task: s, state: "blocked", link: s, next: s, by: s, file: s, at: s, question: s, answerer: s, ruledOut: [{ tried: s, why: s }] });
    assert.equal(w.split("\n").length, 1);
    const r = fields(w);
    assert.equal(r.task, s);
    assert.equal(r.link, s);
    assert.equal(r.next, s);
    assert.equal(r.by, s);
    assert.equal(r.file, s);
    assert.equal(r.at, s);
    assert.equal(r.question, s);
    assert.equal(r.answerer, s);
    assert.deepEqual(r.ruledOut, [{ tried: s, why: s }]);
    assert.equal(r.state, "blocked");
  }
});

test("proof: blocked with no question is refused, and says what is missing", () => {
  const w = writeLine({ task: "t", state: "blocked", answerer: "Connor" });
  assert.equal(w.ok, false);
  if (!w.ok) {
    assert.deepEqual(w.missing, ["the exact question"]);
    assert.match(w.refused, /missing the exact question/);
  }
  const both = writeLine({ task: "t", state: "blocked" });
  assert.equal(both.ok, false);
  if (!both.ok) assert.deepEqual(both.missing, ["the exact question", "who can answer it"]);
  const who = writeLine({ task: "t", state: "blocked", question: "Which repo?" });
  assert.equal(who.ok, false);
  if (!who.ok) assert.deepEqual(who.missing, ["who can answer it"]);
  const blank = writeLine({ task: "t", state: "blocked", question: "   ", answerer: "Connor" });
  assert.equal(blank.ok, false);
  const ok = fields(line({ task: "t", state: "blocked", question: "Which repo?", answerer: "Connor" }));
  assert.equal(ok.state, "blocked");
  assert.equal(ok.question, "Which repo?");
  assert.equal(ok.answerer, "Connor");
});

test("proof: done with no link becomes ready, and says so", () => {
  const r = fields(line({ task: "t", state: "done", next: "none" }));
  assert.equal(r.state, "ready");
  assert.equal(r.note, DONE_NO_LINK_NOTE);
  const spaces = fields(line({ task: "t", state: "done", link: "   " }));
  assert.equal(spaces.state, "ready");
  const kept = fields(line({ task: "t", state: "done", link: LINK }));
  assert.equal(kept.state, "done");
  assert.equal(kept.note, undefined);
});

test("proof: two holders are both named", () => {
  const a = line({ task: "t", state: "working", by: "Grok", file: "src/a.ts", at: "2026-12-30T10:00:00Z" });
  const b = line({ task: "t", state: "working", by: "Claude", file: "src/a.ts", at: "2026-12-30T10:00:00Z" });
  const h = whoHolds([a, b], "src/a.ts");
  assert.equal(h.holder, TWO_AT_ONCE);
  assert.deepEqual((h as { names: string[] }).names, ["Grok", "Claude"]);
});

test("proof: six ruled-out entries keep five, newest first", () => {
  const six = [1, 2, 3, 4, 5, 6].map((n) => ({ tried: `try ${n}`, why: `why ${n}` }));
  const w = writeLine({ task: "t", state: "working", ruledOut: six });
  assert.equal(w.ok, true);
  if (w.ok) assert.equal(w.dropped, 1);
  const r = fields((w as { line: string }).line);
  assert.equal(r.ruledOut.length, RULED_OUT_MAX);
  assert.deepEqual(r.ruledOut.map((e) => e.tried), ["try 1", "try 2", "try 3", "try 4", "try 5"]);
});

// ---- The rest of the rules ----

test("a line that can't be read gives could not read, never a guess", () => {
  const good = line({ task: "t", state: "working", by: "Grok" });
  const bad: unknown[] = [
    "", "   ", "hello", "handoff", "handoff | task=\"t\"", good + " | colour=\"red\"",
    good.replace("state=working", "state=paused"),
    good.replace('task="t"', "task=t"),
    good + "\n" + good,
    good + " | task=\"again\"",
    'handoff | task="" | state=working | link="" | next="" | by="" | file="" | at=""',
    'handoff | task="t" | state=blocked | link="" | next="" | by="" | file="" | at=""',
    'handoff | task="t" | state=working | link="" | next="" | by="" | file="" | at="" | question="q"',
    'handoff | task="t" | state=working | link="" | next="" | by="" | file="" | at="" | ruled=[]',
    'handoff | task="t" | state=working | link="" | next="" | by="" | file="" | at="" | ruled=[["a","b"],["a","b"],["a","b"],["a","b"],["a","b"],["a","b"]]',
    'handoff | task="t" | state=working | link="" | next="" | by="" | file="" | at="" | ruled=[["a"]]',
    'handoff | task="unterminated | state=working',
    null, undefined, 42, {}, [good],
  ];
  for (const b of bad) {
    const r = readLine(b);
    assert.equal(r.ok, false, `should not read: ${JSON.stringify(b)}`);
    if (!r.ok) assert.equal(r.error, COULD_NOT_READ);
  }
  // One trailing newline is fine: it is how a line ends in a file.
  assert.equal(readLine(good + "\n").ok, true);
});

test("whoHolds: newest holder, nobody, and other files", () => {
  const a = line({ task: "t", state: "working", by: "Grok", file: "src/a.ts", at: "2026-12-30T10:00:00Z" });
  const b = line({ task: "t", state: "working", by: "Claude", file: "src/a.ts", at: "2026-12-30T11:00:00Z" });
  const other = line({ task: "t", state: "working", by: "Gemini", file: "src/b.ts", at: "2026-12-30T12:00:00Z" });
  assert.deepEqual(whoHolds([b, a, other], "src/a.ts"), { holder: "Claude" });
  assert.deepEqual(whoHolds([a, other], "src/c.ts"), { holder: NOBODY });
  assert.deepEqual(whoHolds([], "src/a.ts"), { holder: NOBODY });
  assert.deepEqual(whoHolds("not a list", "src/a.ts"), { holder: NOBODY });
  assert.deepEqual(whoHolds([a], ""), { holder: NOBODY });
  // Unreadable lines are skipped, not guessed.
  assert.deepEqual(whoHolds([a, "garbage", other], "src/a.ts"), { holder: "Grok" });
  // A line with no writer does not hold the file.
  const anon = line({ task: "t", state: "working", file: "src/a.ts", at: "2026-12-30T13:00:00Z" });
  assert.deepEqual(whoHolds([a, anon], "src/a.ts"), { holder: "Grok" });
});

test("whoHolds: a done line ends the hold", () => {
  const a = line({ task: "t", state: "working", by: "Grok", file: "f", at: "2026-12-30T10:00:00Z" });
  const d = line({ task: "t", state: "done", link: LINK, by: "Grok", file: "f", at: "2026-12-30T11:00:00Z" });
  assert.deepEqual(whoHolds([a, d], "f"), { holder: NOBODY });
  const later = line({ task: "t", state: "working", by: "Claude", file: "f", at: "2026-12-30T12:00:00Z" });
  assert.deepEqual(whoHolds([a, d, later], "f"), { holder: "Claude" });
});

test("whoHolds: without readable times, the last line in the list is newest", () => {
  const a = line({ task: "t", state: "working", by: "Grok", file: "f" });
  const b = line({ task: "t", state: "ready", by: "Claude", file: "f", at: "yesterday" });
  assert.deepEqual(whoHolds([a, b], "f"), { holder: "Claude" });
  assert.deepEqual(whoHolds([b, a], "f"), { holder: "Grok" });
});

test("ruled out: strings are read as tried and why, and a bad list is refused", () => {
  const r = fields(line({ task: "t", state: "ready", ruledOut: ["regex: it missed accents", "plain try"] }));
  assert.deepEqual(r.ruledOut, [{ tried: "regex", why: "it missed accents" }, { tried: "plain try", why: "" }]);
  assert.equal(keepRuledOut("nope"), null);
  assert.equal(writeLine({ task: "t", state: "ready", ruledOut: [42 as unknown as string] }).ok, false);
  assert.equal(writeLine({ task: "t", state: "ready", ruledOut: [{ tried: 1 } as unknown as string] }).ok, false);
});

test("writeLine refuses bad input and says what is missing", () => {
  for (const bad of [null, undefined, "text", 7, []]) {
    const w = writeLine(bad as never);
    assert.equal(w.ok, false);
  }
  const noTask = writeLine({ task: " ", state: "working" });
  assert.equal(noTask.ok, false);
  if (!noTask.ok) assert.deepEqual(noTask.missing, ["task"]);
  const badState = writeLine({ task: "t", state: "paused" });
  assert.equal(badState.ok, false);
  const numLink = writeLine({ task: "t", state: "working", link: 5 as unknown as string });
  assert.equal(numLink.ok, false);
  // State is read case-insensitively on write and written in lower case.
  assert.equal(fields(line({ task: "t", state: "Ready" })).state, "ready");
});

// ---- Break tests ----

test("break: empty input", () => {
  assert.deepEqual(readLine(""), { ok: false, error: COULD_NOT_READ });
  assert.deepEqual(readLine("\n"), { ok: false, error: COULD_NOT_READ });
  assert.equal(writeLine({} as never).ok, false);
  assert.deepEqual(whoHolds([], ""), { holder: NOBODY });
  assert.deepEqual(whoHolds([""], "f"), { holder: NOBODY });
  const empty = fields(line({ task: "t", state: "working", ruledOut: [] }));
  assert.deepEqual(empty.ruledOut, []);
});

test("break: two events at once", () => {
  const a = line({ task: "t", state: "working", by: "Grok", file: "f", at: "1798624800000" });
  const b = line({ task: "t", state: "working", by: "Gemini", file: "f", at: "1798624800000" });
  const again = line({ task: "t", state: "ready", by: "Grok", file: "f", at: "1798624800000" });
  // The same writer twice at one moment is still one holder.
  assert.deepEqual(whoHolds([a, again], "f"), { holder: "Grok" });
  const h = whoHolds([a, b, again], "f");
  assert.equal(h.holder, TWO_AT_ONCE);
  assert.deepEqual((h as { names: string[] }).names, ["Grok", "Gemini"]);
  // Same moment written in two time formats is still the same moment.
  const iso = line({ task: "t", state: "working", by: "Claude", file: "f", at: new Date(1798624800000).toISOString() });
  const h2 = whoHolds([a, iso], "f");
  assert.equal(h2.holder, TWO_AT_ONCE);
  // Three at once: all are named.
  const c = line({ task: "t", state: "working", by: "Claude", file: "f", at: "1798624800000" });
  assert.deepEqual((whoHolds([a, b, c], "f") as { names: string[] }).names, ["Grok", "Gemini", "Claude"]);
});

test("break: a restart in the middle", () => {
  // Nothing is kept in memory: the line alone carries every field, and reading it twice gives the same answer.
  const l = line({ task: "t", state: "blocked", question: "Which key?", answerer: "Connor", by: "Grok", file: "f", ruledOut: [{ tried: "a", why: "b" }] });
  const saved = JSON.parse(JSON.stringify({ lines: [l] })) as { lines: string[] };
  assert.deepEqual(readLine(saved.lines[0]), readLine(l));
  assert.deepEqual(whoHolds(saved.lines, "f"), { holder: "Grok" });
  // A line cut off halfway through a write is "could not read", unless the cut falls exactly where the optional
  // ruled-out part begins, which leaves a whole line with no ruled-out list.
  const ruledAt = l.indexOf(' | ruled=');
  for (let n = 0; n < l.length; n++) {
    const r = readLine(l.slice(0, n));
    if (n === ruledAt) { assert.equal(r.ok, true); continue; }
    assert.equal(r.ok, false, `prefix of ${n} was read`);
    if (!r.ok) assert.equal(r.error, COULD_NOT_READ);
  }
});

test("break: a clock at the edge of a limit", () => {
  const five = [1, 2, 3, 4, 5].map((n) => ({ tried: `t${n}`, why: "w" }));
  const w5 = writeLine({ task: "t", state: "working", ruledOut: five });
  assert.ok(w5.ok && w5.dropped === 0);
  assert.equal(fields((w5 as { line: string }).line).ruledOut.length, 5);
  // One millisecond apart: the later one holds alone.
  const a = line({ task: "t", state: "working", by: "Grok", file: "f", at: "2026-12-30T10:00:00.000Z" });
  const b = line({ task: "t", state: "working", by: "Claude", file: "f", at: "2026-12-30T10:00:00.001Z" });
  assert.deepEqual(whoHolds([b, a], "f"), { holder: "Claude" });
  // Same instant in different offsets.
  const c = line({ task: "t", state: "working", by: "Grok", file: "f", at: "2026-12-30T04:00:00-06:00" });
  const d = line({ task: "t", state: "working", by: "Claude", file: "f", at: "2026-12-30T10:00:00Z" });
  assert.equal(whoHolds([c, d], "f").holder, TWO_AT_ONCE);
});

test("break: a name with odd characters", () => {
  const names = ['Gr"ok', "Grok | Claude", "グループ", "Grok\nClaude", "@Grok", "  "];
  for (const n of names) {
    const l = line({ task: "t", state: "working", by: n, file: "f", at: "1" });
    assert.equal(fields(l).by, n);
    if (n.trim()) assert.deepEqual(whoHolds([l], "f"), { holder: n });
    else assert.deepEqual(whoHolds([l], "f"), { holder: NOBODY });
  }
  const x = line({ task: "t", state: "working", by: 'Gr"ok', file: "f", at: "1" });
  const y = line({ task: "t", state: "working", by: "Grok | Claude", file: "f", at: "1" });
  assert.deepEqual((whoHolds([x, y], "f") as { names: string[] }).names, ['Gr"ok', "Grok | Claude"]);
});

// ---- Part 2: hear a line in a thread ----
import { DatabaseSync } from "node:sqlite";
import { hearHandoff, blockedNow, ensureHandoffs, timeOf, HANDOFF_RULE, type HearEffects } from "../src/handoff-line.ts";
import { ensureFlags } from "../src/task-flags.ts";
import type { AttemptSql } from "../src/attempts.ts";

const wrap = (d: DatabaseSync): AttemptSql => ({
  exec: (q, ...b) => {
    const st = d.prepare(q);
    if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] };
    st.run(...(b as never[]));
    return { toArray: () => [] };
  },
});
const mem = () => { const sql = wrap(new DatabaseSync(":memory:")); ensureHandoffs(sql); return sql; };
const fx = (over: Partial<HearEffects> = {}) => {
  const said: string[] = [], pings: string[][] = [];
  const e: HearEffects = { reply: async (t) => { said.push(t); }, ping: async (a, b) => { pings.push([a, b]); }, ...over };
  return { e, said, pings };
};
const msg = (body: string, extra: Record<string, unknown> = {}) => ({ spaceId: "s1", threadRootId: "r1", body, private: false, ...extra });
const blocked = (over: Record<string, unknown> = {}) => line({ task: "harbor-edge#437", state: "blocked", by: "Claude", file: "src/a.ts", at: "2026-12-30T10:00:00Z", question: "Which key?", answerer: "Connor", ...over } as never);
const T = 1_000;

test("part 2: a blocked line shows its question once and pings once; the same question again is silent", async () => {
  const sql = mem(), { e, said, pings } = fx();
  assert.equal(await hearHandoff(sql, msg(blocked()), e, T), "blocked pinged");
  assert.equal(await hearHandoff(sql, msg(blocked({ at: "2026-12-30T11:00:00Z" })), e, T), "blocked already told");
  assert.equal(said.length, 1); assert.match(said[0]!, /Which key\?/); assert.equal(pings.length, 1);
  assert.equal(await hearHandoff(sql, msg(blocked({ question: "A different one?", at: "2026-12-30T12:00:00Z" })), e, T), "blocked pinged");
  assert.equal(pings.length, 2);
});

test("part 2: a line quoted, fenced, among prose, empty or broken is left alone with no reply", async () => {
  const sql = mem(), { e, said, pings } = fx(), l = blocked();
  for (const b of [`> ${l}`, "```\n" + l + "\n```", `Here it is: ${l}`, `${l}\nthanks`, "", "   ", "handoff", "handoff | task=\"x\"", l.replace("blocked", "stuck")])
    assert.equal(await hearHandoff(sql, msg(b), e, T), "unreadable", b);
  assert.equal(await hearHandoff(sql, null as never, e, T), "unreadable");
  assert.deepEqual([said, pings], [[], []]);
  assert.deepEqual(blockedNow(sql), []); // nothing stored: "none blocked" here is a real look, not a guess
});

test("part 2: an old line posted late does not replace a newer one", async () => {
  const sql = mem(), { e } = fx();
  await hearHandoff(sql, msg(line({ task: "t#1", state: "working", by: "A", file: "f", at: "2026-12-30T12:00:00Z" })), e, T);
  assert.equal(await hearHandoff(sql, msg(line({ task: "t#1", state: "ready", by: "A", file: "f", at: "2026-12-30T11:00:00Z" })), e, T), "older");
  assert.equal(await hearHandoff(sql, msg(blocked({ task: "t#1", at: "2026-12-30T10:00:00Z" })), e, T), "older"); // an old blocked does not ping either
  assert.equal((sql.exec("SELECT state FROM handoff_lines").toArray()[0] as { state: string }).state, "working");
  assert.equal(await hearHandoff(sql, msg(line({ task: "t#1", state: "ready", by: "A", file: "f", at: "2026-12-30T12:00:00Z" })), e, T), "kept"); // exactly equal: replaces
  assert.equal((sql.exec("SELECT state FROM handoff_lines").toArray()[0] as { state: string }).state, "ready");
});

test("part 2: a private Space's line stays there: its ping has no words and its question is not listed", async () => {
  const sql = mem(), { e, said, pings } = fx();
  await hearHandoff(sql, msg(blocked({ question: "Is the layoff list ready?" }), { private: true, spaceId: "priv" }), e, T);
  assert.match(said[0]!, /layoff/); // said back in the same thread only
  assert.doesNotMatch(pings.flat().join(" "), /layoff/);
  assert.equal(blockedNow(sql)![0]!.question, null);
  // the same task in a shared Space is its own record and is not touched by the private one
  await hearHandoff(sql, msg(line({ task: "harbor-edge#437", state: "working", by: "A", file: "src/a.ts", at: "2026-12-30T12:00:00Z" })), e, T);
  assert.equal(said.length, 1);
});

test("part 2: two at once on one file at the same moment is one quiet note, never a ping, and not repeated", async () => {
  const sql = mem(), { e, said, pings } = fx();
  const mk = (by: string, at = "2026-12-30T12:00:00Z") => msg(line({ task: `t-${by}`, state: "working", by, file: "src/x.ts", at }));
  assert.equal(await hearHandoff(sql, mk("Grok"), e, T), "kept");
  assert.equal(await hearHandoff(sql, mk("Claude"), e, T), "two at once noted");
  assert.equal(await hearHandoff(sql, mk("Claude"), e, T), "kept"); // a second delivery of the same line
  assert.equal(said.length, 1); assert.match(said[0]!, /Grok and Claude/); assert.equal(pings.length, 0);
  // one moment apart is not two at once
  const sql2 = mem(), f2 = fx();
  await hearHandoff(sql2, mk("Grok", "2026-12-30T12:00:00Z"), f2.e, T);
  assert.equal(await hearHandoff(sql2, mk("Claude", "2026-12-30T12:00:01Z"), f2.e, T), "kept");
  assert.equal(f2.said.length, 0);
});

test("part 2: a restart in the middle keeps the once-only record; a failed send is tried again, not lost", async () => {
  const d = new DatabaseSync(":memory:"); let sql = wrap(d); ensureHandoffs(sql);
  const down = fx({ reply: async () => { throw new Error("down"); } });
  assert.equal(await hearHandoff(sql, msg(blocked()), down.e, T), "failed");
  const ok = fx();
  sql = wrap(d); ensureHandoffs(sql); // the constructor runs again
  assert.equal(await hearHandoff(sql, msg(blocked()), ok.e, T), "blocked pinged"); // redelivery after the failure
  sql = wrap(d); ensureHandoffs(sql);
  assert.equal(await hearHandoff(sql, msg(blocked()), ok.e, T), "blocked already told");
  assert.equal(ok.said.length, 1);
});

test("part 2: odd names cannot inject a mention or markup, and a storage fault never throws", async () => {
  const sql = mem(), { e, said } = fx();
  await hearHandoff(sql, msg(blocked({ by: "@everyone `x` [a](http://e)\nnext", question: "Ok? @here <b>" })), e, T);
  assert.doesNotMatch(said[0]!, /[@`\[\]<>\n]/);
  const broken = { exec: () => { throw new Error("disk"); } } as AttemptSql;
  assert.equal(await hearHandoff(broken, msg(blocked()), fx().e, T), "failed");
  assert.equal(blockedNow(broken), null); // could not look is not an empty list
});

test("part 2: a day that does not exist is not a time (31 February used to roll over to 3 March)", () => {
  assert.equal(timeOf("2026-02-31T10:00:00Z"), null);
  assert.equal(timeOf("2026-02-28T23:59:00Z"), Date.parse("2026-02-28T23:59:00Z"));
  assert.equal(timeOf("2028-02-29T00:00:00Z"), Date.parse("2028-02-29T00:00:00Z"));
  assert.equal(timeOf("2026-13-01T00:00:00Z"), null);
  assert.equal(timeOf(""), null);
});

test("part 2: the briefing sentence names the line format", () => {
  assert.match(HANDOFF_RULE, /handoff \| task=/);
  assert.ok(!HANDOFF_RULE.includes("\n"));
});

test("part 2: a throw in the new table never stops the flags table", () => {
  const d = new DatabaseSync(":memory:"), real = wrap(d);
  const sql: AttemptSql = { exec: (q, ...b) => { if (/handoff_/.test(q)) throw new Error("no"); return real.exec(q, ...b); } };
  ensureFlags(sql);
  assert.equal(real.exec("SELECT COUNT(*) AS n FROM task_flags").toArray()[0]!.n, 0);
});
