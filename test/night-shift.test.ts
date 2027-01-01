// Runway 284, part 2: the night shift against a made-up GitHub with real label rules and made-up times.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { emptyRecord, morningText, nightCommand, nightStep, parseHours, ticketOf, triedOf, NIGHT_TZ, type NightRecord } from "../src/night-shift.ts";
import type { NightSettings } from "../src/night-window.ts";
import { IntakeBrain } from "../src/intake.ts";
import { repoCommand } from "../src/agent.ts";

const S: NightSettings = { enabled: true, startMinutes: 22 * 60 + 30, stopMinutes: 6 * 60 + 30, tz: NIGHT_TZ };
const ct = (iso: string) => Date.parse(`${iso}-06:00`), MIN = 60_000;
const GOOD = "**Goal:** the list sorts by age\n\nBudget: 60 minutes, 2 tries, 300 lines\n\n## Files you may touch\n`src/list.ts`\n\n## Files you may not touch\n`.github/`, secrets\n\n## Checks\n- `npm test` passes\n";

function world(issues: Record<number, { body: string; labels: string[]; title?: string }>) {
  const g = { issues: {} as Record<number, any>, pulls: [] as any[], comments: {} as Record<number, any[]>, log: [] as string[], stopped: [] as string[], fail: "", now: 0, canStop: true };
  for (const [n, i] of Object.entries(issues)) g.issues[Number(n)] = { number: Number(n), title: i.title ?? `Issue ${n}`, body: i.body, labels: i.labels.map((name) => ({ name })), state: "open", html_url: `u/${n}`, updated_at: new Date(0).toISOString() };
  const has = (i: any, l: string) => i.labels.some((x: any) => x.name === l);
  const gh = async (m: string, p: string, b?: any): Promise<unknown> => {
    if (m !== "GET") g.log.push(`${m} ${p.replace("/repos/o/r/", "")}${b?.labels ? ` ${b.labels}` : ""}`);
    if (g.fail && `${m} ${p}`.includes(g.fail)) throw new Error(`GitHub ${m} ${p} → 502`);
    if (p.includes("/pulls?")) return g.pulls; if (/\/pulls\/\d+$/.test(p)) return { additions: 40, deletions: 2 };
    if (p.includes("/issues?")) return Object.values(g.issues).filter((i: any) => i.state === "open" && has(i, "night"));
    const n = Number(/issues\/(\d+)/.exec(p)?.[1]), i = g.issues[n];
    if (/\/comments/.test(p)) { if (m === "GET") return g.comments[n] ?? []; (g.comments[n] ??= []).push({ body: b.body, user: { login: "connor" }, created_at: new Date(g.now).toISOString() }); return { id: 1 }; }
    if (/\/labels$/.test(p)) { for (const l of b.labels) if (!has(i, l)) i.labels.push({ name: l }); i.updated_at = new Date(g.now).toISOString(); return []; }
    if (m === "DELETE") { const l = decodeURIComponent(p.split("/labels/")[1]!); if (!has(i, l)) throw new Error("GitHub DELETE → 404"); i.labels = i.labels.filter((x: any) => x.name !== l); return []; }
    return i;
  };
  let rec: NightRecord = emptyRecord();
  const step = async (at: number, s: NightSettings | null = S) => { g.now = at; const r = structuredClone(rec); await nightStep({ gh, save: async (x) => { rec = structuredClone(x); }, stopRun: async (run) => { g.stopped.push(run); return g.canStop ? { ok: true, text: "Stopping." } : { ok: false, text: "Harbor's GitHub key isn't allowed to stop runs." }; } }, "o/r", s, r, at); };
  const labels = (n: number) => g.issues[n].labels.map((x: any) => x.name);
  const build = (n: number, at: number, body = "Working https://github.com/o/r/actions/runs/77\n- [x] Read the code\n- [ ] Write the test") => { g.issues[n].labels.push({ name: "building" }); g.issues[n].updated_at = new Date(at).toISOString(); (g.comments[n] ??= []).push({ body, user: { login: "claude[bot]" }, created_at: new Date(at).toISOString(), updated_at: new Date(at).toISOString() }); };
  return { g, step, labels, build, rec: () => rec, gh };
}

test("hours and commands are read, and ordinary words are left alone", () => {
  assert.deepEqual(parseHours("22:30-06:30"), { startMinutes: 1350, stopMinutes: 390 }); assert.deepEqual(parseHours("22:30 to 6:30"), { startMinutes: 1350, stopMinutes: 390 });
  for (const bad of ["24:00-06:00", "22:60-06:00", "22:30-22:30", "late"]) assert.equal(parseHours(bad), null, bad);
  assert.deepEqual(nightCommand("night off"), { kind: "off" }); assert.deepEqual(nightCommand("Night."), { kind: "show" }); assert.deepEqual(nightCommand("night 22:30–06:30"), { kind: "on", startMinutes: 1350, stopMinutes: 390 });
  assert.deepEqual(nightCommand("night 25:00-06:00"), { kind: "unclear" }); assert.equal(nightCommand("night check"), null); assert.equal(nightCommand("nightly report"), null); assert.equal(nightCommand("night mode looks great"), null);
  for (const t of ["night", "night off", "night 22:30-06:30"]) assert.equal(repoCommand(t), null, `${t} means nothing else`);
});

test("the four fields are read from a real order", () => {
  const t = ticketOf({ number: 5, title: "Sort", body: GOOD, labels: ["night"] });
  assert.equal(t.outcome, "the list sorts by age"); assert.match(t.limits!, /secrets/); assert.equal(t.checkCommand, "npm test"); assert.deepEqual(t.budget, { minutes: 60, tries: 2, lines: 300 }); assert.deepEqual(t.paths, ["src/list.ts"]);
  assert.deepEqual(ticketOf({ number: 5, body: GOOD.replace("src/list.ts", "src/login.ts"), labels: [] }).categories, ["sign-in"]);
  assert.equal(ticketOf({ number: 5, body: "<!-- **Goal:** hidden -->", labels: [] }).outcome, "", "a hidden note is not a field");
  assert.deepEqual(triedOf("- [x] a\n- [ ] b\n/actions/runs/9"), { tried: ["a"], nextToTry: "b", run: "9" });
});

test("the proof: a good ticket starts, one with no check asks, a stuck one parks, and day work is not touched", async () => {
  const w = world({ 1: { body: GOOD, labels: ["night"] }, 2: { body: GOOD.replace(/## Checks[\s\S]*/, ""), labels: ["night"] }, 3: { body: GOOD, labels: ["night"] }, 9: { body: GOOD, labels: ["train"] } });
  await w.step(ct("2027-01-05T21:00")); assert.deepEqual(w.g.log, [], "before the hours: nothing");
  const t0 = ct("2027-01-05T22:31"); await w.step(t0);
  assert.ok(w.labels(1).includes("ready")); assert.ok(!w.labels(2).includes("ready")); assert.ok(w.labels(3).includes("ready")); assert.ok(!w.labels(9).includes("ready"));
  assert.match(w.g.comments[2]![0].body, /check command/); await w.step(t0 + 5 * MIN); assert.equal(w.g.comments[2]!.length, 1, "asked once");
  w.build(1, t0 + 6 * MIN); w.build(3, t0 + 6 * MIN);
  w.g.pulls = [{ number: 50, body: "Closes #1" }]; await w.step(t0 + 20 * MIN); assert.ok(!w.labels(3).includes("night-parked"), "14 minutes is not stuck");
  await w.step(t0 + 26 * MIN); assert.ok(w.labels(3).includes("night-parked")); assert.ok(!w.labels(3).includes("building")); assert.ok(!w.labels(3).includes("ready")); assert.deepEqual(w.g.stopped, ["77"]);
  const note = w.g.comments[3]!.at(-1).body; assert.match(note, /Tried: Read the code/); assert.match(note, /Next to try: Write the test/);
  const text = morningText(S, w.rec(), ct("2027-01-06T07:00")), rows = text.split("\n");
  assert.match(rows[1]!, /\[parked\] #3/); assert.match(text, /\[done\] #1 .*42 lines/); assert.match(text, /\[skipped\] #2 .*not logged/);
  assert.equal(morningText(S, w.rec(), ct("2027-01-08T07:00")), "🌙 **Night shift:** nothing ran.", "an old night is not told again");
  await w.step(t0 + 30 * MIN); assert.ok(!w.labels(3).includes("ready"), "parked stays parked");
});

test("a question is asked once, and asked again only when it is a different one", async () => {
  const w = world({ 2: { body: GOOD.replace(/## Checks[\s\S]*/, ""), labels: ["night"] } }), t = ct("2027-01-05T23:00");
  for (let i = 0; i < 4; i++) await w.step(t + i * 5 * MIN); assert.equal(w.g.comments[2]!.length, 1);
  w.g.issues[2].body = GOOD.replace(/Budget:.*/, ""); await w.step(t + 30 * MIN); await w.step(t + 35 * MIN); assert.equal(w.g.comments[2]!.length, 2); assert.match(w.g.comments[2]![1].body, /minute budget/);
  w.g.issues[2].body = GOOD; await w.step(t + 40 * MIN); assert.ok(w.labels(2).includes("ready"));
});

test("at the stop time nothing new starts: what had not started goes back, a running one may finish", async () => {
  const w = world({ 1: { body: GOOD, labels: ["night"] }, 2: { body: GOOD, labels: ["night"] }, 3: { body: GOOD, labels: ["night"] } }), late = ct("2027-01-06T06:00");
  await w.step(late); w.build(1, late + 25 * MIN);
  await w.step(ct("2027-01-06T06:16")); assert.ok(!w.labels(2).includes("ready"), "closing takes back what has not started"); assert.ok(!w.labels(3).includes("ready"));
  await w.step(ct("2027-01-06T06:31")); assert.ok(w.labels(1).includes("building")); assert.deepEqual(w.g.stopped, []);
  w.g.pulls = [{ number: 51, head: { ref: "claude/issue-1-x" } }]; await w.step(ct("2027-01-06T06:40")); assert.match(morningText(S, w.rec(), ct("2027-01-06T07:30")), /\[done\] #1/);
});

test("a ready a person gave is never taken back, a missed night is skipped, and a restart gives no second start", async () => {
  const w = world({ 1: { body: GOOD, labels: ["night", "ready"] }, 2: { body: GOOD, labels: ["night"] } }), t = ct("2027-01-05T23:00");
  await w.step(t); await w.step(t); assert.equal(w.g.log.filter((l) => l === "POST issues/2/labels ready").length, 1);
  await w.step(ct("2027-01-06T07:00")); assert.ok(w.labels(1).includes("ready")); assert.ok(!w.labels(2).includes("ready"));
  const n = w.g.log.length; await w.step(ct("2027-01-06T12:00")); assert.equal(w.g.log.length, n, "by day it does nothing");
});

test("the night the clocks go back: the repeated hour starts nothing twice", async () => {
  const w = world({ 1: { body: GOOD, labels: ["night"] } }); // 7 Nov 2027, 01:30 happens twice in Texas
  const first = Date.parse("2027-11-07T06:30:00Z"); await w.step(first); w.build(1, first + 5 * MIN); w.g.pulls = [{ number: 5, body: "Closes #1" }];
  await w.step(first + 60 * MIN); await w.step(first + 65 * MIN); assert.equal(w.g.log.filter((l) => l.endsWith(" ready") && l.startsWith("POST")).length, 1);
});

test("GitHub down: nothing changes, and a label that failed is not remembered as given", async () => {
  const w = world({ 1: { body: GOOD, labels: ["night"] } }), t = ct("2027-01-05T23:00");
  w.g.fail = "GET /repos/o/r/pulls?"; await assert.rejects(w.step(t)); assert.deepEqual(w.rec(), emptyRecord());
  w.g.fail = "POST /repos/o/r/issues/1/labels"; await assert.rejects(w.step(t)); assert.deepEqual(w.rec().added, {});
  w.g.fail = ""; await w.step(t); assert.ok(w.labels(1).includes("ready"));
});

test("never at night: sign-in files, workflows, and what a person marked as a choice", async () => {
  const w = world({ 1: { body: GOOD.replace("src/list.ts", "src/session.ts"), labels: ["night"] }, 2: { body: GOOD.replace("src/list.ts", ".github/workflows/x.yml"), labels: ["night"] }, 3: { body: GOOD, labels: ["night", "product-choice"] } });
  await w.step(ct("2027-01-05T23:00")); for (const n of [1, 2, 3]) { assert.ok(!w.labels(n).includes("ready"), `#${n}`); assert.equal(w.g.comments[n]!.length, 1); }
});

test("a title can't ping or break the morning note", async () => {
  const w = world({ 1: { body: "", labels: ["night"], title: "@kurt [x](http://evil)\n# `hi`" } }); await w.step(ct("2027-01-05T23:00"));
  assert.doesNotMatch(morningText(S, w.rec(), ct("2027-01-06T07:00")), /@kurt|\]\(|`|\n# /);
});

function brain(w: ReturnType<typeof world>) {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>();
  const sql = { exec: (q: string, ...a: unknown[]) => { const rows = db.prepare(q).all(...(a as never[])); return { toArray: () => rows, one: () => rows[0] }; } };
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql, get: async (k: string) => structuredClone(kv.get(k)), put: async (k: string, v: unknown) => void kv.set(k, structuredClone(v)), delete: async (k: string) => kv.delete(k), list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "o", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", KNOWLEDGE_REPO: "o/r", MERGE_MEMBERS: "connor", APEX_DOMAIN: "x.test" } as never) as any;
  b.gh = w.gh; b.agentIds = async () => new Set(["grok"]); b.stopRun = async (_r: string, run: string) => { w.g.stopped.push(run); return { ok: w.g.canStop, text: w.g.canStop ? "Stopping." : "Harbor's GitHub key isn't allowed to stop runs." }; };
  return { b, kv };
}
const ON = { kind: "on", startMinutes: 1350, stopMinutes: 390 } as const;

test("who may: hours only from a named person, off from any person, nothing from an agent; off until hours are set", async () => {
  const w = world({ 1: { body: GOOD, labels: ["night"] } }), { b } = brain(w), t = ct("2027-01-05T23:00");
  await b.nightTick(t); assert.deepEqual(w.g.log, [], "off until a person sets the hours"); assert.match((await b.nightSay({ kind: "show" }, "x", t)).text, /off/);
  assert.equal((await b.nightSay(ON, "kurt", t)).status, 403); assert.equal((await b.nightSay(ON, "grok", t)).status, 403); assert.equal((await b.nightSay(ON, "", t)).status, 403);
  assert.equal((await b.nightSay(ON, "connor", t)).ok, true); await b.nightTick(t); assert.ok(w.labels(1).includes("ready"));
  assert.equal((await b.nightSay({ kind: "off" }, "grok", t)).status, 403); assert.ok(w.labels(1).includes("ready"));
  const r = await b.nightSay({ kind: "off" }, "kurt", t); assert.match(r.text, /Stopped: #1/); assert.ok(!w.labels(1).includes("ready"));
  await b.nightTick(t + 5 * MIN); assert.ok(!w.labels(1).includes("ready"), "off stays off");
});

test("the stop switch in the middle: queued and running both stop, and what may still run is said", async () => {
  const w = world({ 1: { body: GOOD, labels: ["night"] }, 2: { body: GOOD, labels: ["night"] } }), { b } = brain(w), t = ct("2027-01-05T23:00");
  await b.nightSay(ON, "connor", t); await b.nightTick(t); w.build(1, t + MIN); w.g.canStop = false;
  const r = await b.nightSay({ kind: "off" }, "connor", t + 2 * MIN);
  assert.match(r.text, /#1 may still run/); assert.ok(w.labels(1).includes("building"), "it may still go, so it keeps its slot"); assert.ok(!w.labels(2).includes("ready")); assert.deepEqual(w.g.stopped, ["77"]);
});

test("off with GitHub down still switches off, and says what it could not stop", async () => {
  const w = world({ 1: { body: GOOD, labels: ["night"] } }), { b } = brain(w), t = ct("2027-01-05T23:00");
  await b.nightSay(ON, "connor", t); await b.nightTick(t); w.g.fail = "GET";
  assert.match((await b.nightSay({ kind: "off" }, "connor", t)).text, /Could not stop yet: #1/); w.g.fail = ""; await b.nightTick(t + 5 * MIN); assert.ok(!w.labels(1).includes("ready"));
});

test("a tick and an off at the same moment leave nothing started", async () => {
  const w = world({ 1: { body: GOOD, labels: ["night"] } }), { b } = brain(w), t = ct("2027-01-05T23:00");
  await b.nightSay(ON, "connor", t); await Promise.all([b.nightTick(t), b.nightSay({ kind: "off" }, "connor", t), b.nightTick(t)]); assert.ok(!w.labels(1).includes("ready"));
});
