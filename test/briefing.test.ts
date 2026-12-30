// One briefing for every agent, and clocking in and out (runway 264, 266).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { IntakeBrain } from "../src/intake.ts";
import { repoCommand } from "../src/agent.ts";
import worker from "../src/worker.ts";
import { RULES_VERSION, brief, briefText, clock, ensureBriefing, holding, taskName, waitingFor, type Agent } from "../src/briefing.ts";
import type { AttemptSql } from "../src/attempts.ts";

const sqlOf = (db = new DatabaseSync(":memory:")): AttemptSql => ({ exec: (q, ...a) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] }; st.run(...(a as never[])); return { toArray: () => [] }; } });
const T0 = Date.parse("2026-12-30T12:00:00Z"), grok: Agent = { id: "g", name: "Chief of Staff - Grok", engine: "grok" }, claude: Agent = { id: "c", name: "Claude", engine: "claude" }, anti: Agent = { id: "a", name: "Antigravity", engine: "gemini" };
const find = (n: string) => ({ grok: { id: "g", name: grok.name }, claude: { id: "c", name: "Claude" } })[n] ?? null;

describe("the clock", () => {
  test("proof: Claude starts, clocks out, and Grok finishes it, with nobody in between", () => {
    const sql = sqlOf(); ensureBriefing(sql);
    assert.equal(clock(sql, claude, { do: "in", task: "#286" }, find, T0).text, "Clocked in on harbor-edge#286.");
    const out = clock(sql, claude, { do: "out", done: "table and counting", next: "add the command", why: "one table per engine, because kinds are not on record", to: "grok" }, find, T0 + 1);
    assert.deepEqual([out.ok, out.to], [true, { id: "g", name: grok.name }]);
    assert.equal(waitingFor(sql, anti, T0 + 2).length, 0, "it has a name on it");
    const [n] = waitingFor(sql, grok, T0 + 2); assert.equal(n!.next, "add the command"); assert.match(n!.why, /because/);
    assert.match(clock(sql, grok, { do: "in", take: n!.id }, find, T0 + 3).text, /harbor-edge#286\. Next: add the command/);
    assert.equal(waitingFor(sql, grok, T0 + 4).length, 0); assert.equal(holding(sql, grok, T0 + 4).length, 1);
    assert.equal(clock(sql, grok, { do: "finish", note: n!.id }, find, T0 + 5).ok, true); assert.equal(holding(sql, grok, T0 + 6).length, 0);
  });
  test("two agents reach for one hand-over: the first gets it; a named one is refused to others", () => {
    const sql = sqlOf(); ensureBriefing(sql);
    const id = clock(sql, claude, { do: "out", task: "#5", done: "a", next: "b" }, find, T0).note!;
    assert.equal(clock(sql, grok, { do: "in", take: id }, find, T0).ok, true); assert.equal(clock(sql, anti, { do: "in", take: id }, find, T0).status, 409); assert.equal(clock(sql, grok, { do: "in", take: id }, find, T0).ok, true, "asking twice is fine");
    const named = clock(sql, claude, { do: "out", task: "#6", done: "a", next: "b", to: "grok" }, find, T0).note!;
    assert.equal(clock(sql, anti, { do: "in", take: named }, find, T0).status, 403); assert.equal(clock(sql, anti, { do: "finish", note: named }, find, T0).status, 404);
    for (const take of ["x", null, -1, 1.5, 999, "1; DROP TABLE handovers"]) assert.equal(clock(sql, anti, { do: "in", take }, find, T0).ok, false, String(take));
  });
  test("a hand-over needs what is done and what is next; stuck needs what and from whom", () => {
    const sql = sqlOf(); ensureBriefing(sql);
    for (const b of [{}, { task: "#1" }, { task: "#1", done: "x" }, { task: "#1", next: "x" }, { task: "#1", stuck: "a key" }, { task: "#1", done: "x", next: "y", to: "nobody" }]) assert.equal(clock(sql, grok, { do: "out", ...b }, find, T0).ok, false, JSON.stringify(b));
    assert.equal(clock(sql, grok, { do: "out", task: "#1", done: "x", next: "y", to: "grok" }, find, T0).ok, false, "not to yourself");
    const s = clock(sql, grok, { do: "out", task: "#1", stuck: "the price list from Connor" }, find, T0); assert.equal(s.ok, true);
    assert.equal(waitingFor(sql, claude, T0 + 1).length, 0, "a stuck task is not up for grabs"); assert.equal(holding(sql, grok, T0 + 1)[0]!.needs, "the price list from Connor");
    clock(sql, grok, { do: "out", task: "1 ", done: "x", next: "y" }, find, T0 + 2);
    clock(sql, grok, { do: "out", task: "#1", done: "now unstuck", next: "y" }, find, T0 + 3); assert.equal(holding(sql, grok, T0 + 4).length, 0, "the newer note replaces the stuck one");
    for (const b of [{ do: "merge" }, {}, { do: null }]) assert.equal(clock(sql, grok, b as never, find, T0).status, 400);
  });
  test("the read marker never goes backward or past now", () => {
    const db = new DatabaseSync(":memory:"), sql = sqlOf(db); ensureBriefing(sql); const seen = () => db.prepare("SELECT seen FROM shifts WHERE agent = 'g'").get()?.seen;
    clock(sql, grok, { do: "seen", through: T0 + 9e9 }, find, T0); assert.equal(seen(), T0); clock(sql, grok, { do: "seen", through: 5 }, find, T0); assert.equal(seen(), T0);
    assert.equal(clock(sql, grok, { do: "seen", through: "soon" }, find, T0).ok, false); clock(sql, grok, { do: "in", task: "#2" }, find, T0 + 1); assert.equal(seen(), T0, "clocking in reads nothing");
  });
  test("notes can't carry a key, call anyone, or run long; a note expires", () => {
    const sql = sqlOf(); ensureBriefing(sql);
    clock(sql, claude, { do: "out", task: "ask @kurt <b>", done: "key ghp_abcdefghijklmnopqrstuvwxyz0123456789 " + "x".repeat(900), next: "[@Grok](#member:g) go" }, find, T0);
    const [n] = waitingFor(sql, grok, T0 + 1); assert.doesNotMatch(JSON.stringify(n), /ghp_|@|<b>|\]\(/); assert.ok(n!.done.length <= 400);
    assert.equal(waitingFor(sql, grok, T0 + 31 * 86_400_000).length, 0);
    assert.equal(taskName("connordmcneely96/Harbor-Edge#007"), "harbor-edge#7"); assert.equal(taskName("nexus-prime-ai-os#12"), "nexus-prime-ai-os#12"); assert.equal(taskName(null), "");
  });
});

describe("the briefing", () => {
  const body = { shift: { state: "idle" as const, task: null }, tasks: [], holding: [], handovers: [], flags: [], changes: [], since: "x" };
  test("the same answer again is tiny, and rules it has are left out", () => {
    const a = brief(grok, body, {}, T0); assert.ok(a.rules?.length); assert.equal(a.unchanged, undefined);
    const b = brief(grok, body, { version: a.version, rules: RULES_VERSION }, T0 + 5000); assert.equal(b.unchanged, true); assert.ok(JSON.stringify(b).length < 160);
    assert.ok(brief(grok, body, { version: a.version }, T0).rules); assert.equal(brief(grok, { ...body, flags: ["x"] }, { version: a.version, rules: RULES_VERSION }, T0).unchanged, undefined);
    assert.match(briefText(brief(grok, { ...body, tasks: null, changes: null }, {}, T0)), /could not be read/);
  });
  const world = () => {
    const kv = new Map<string, unknown>(), sql = sqlOf();
    const b = new IntakeBrain({ blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async () => {}, list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } } as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "s.e.com", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/Nexus-Prime-AI-OS", KNOWLEDGE_REPO: "o/harbor-edge", BUILD_REPOS: "o/Nexus-Prime-AI-OS,o/harbor-edge" } as never) as any;
    b.me = async () => "lld"; b.harbor = async () => ({ members: [{ id: "lld", displayName: "LLD Agent", ownerId: "x" }, { id: "g", displayName: "Chief of Staff - Grok", ownerId: "x" }, { id: "c", displayName: "Claude", ownerId: "x" }, { id: "p", displayName: "Grok Fan" }] });
    const now = new Date().toISOString(); let down = false;
    b.knowledgeRepo = () => "o/harbor-edge"; b.buildRepos = () => ["o/Nexus-Prime-AI-OS", "o/harbor-edge"];
    b.gh = async (_m: string, p: string) => { if (down) throw new Error("502"); const nexus = p.includes("Nexus"); return p.includes("/issues?") ? [{ number: nexus ? 7 : 287, title: nexus ? "Secret floor" : "Check back later", html_url: "u", updated_at: now, labels: [{ name: "engine:grok" }] }, { number: 9, title: "Other", updated_at: now, labels: [{ name: "engine:claude" }] }] : [{ number: nexus ? 137 : 285, title: nexus ? "Private words" : "Planted text", merged_at: now }]; };
    return { b, down: () => { down = true; b.cache.clear(); } };
  };
  test("proof: two agents start cold; each names its own task and the last change, and no private repo's words", async () => {
    const { b, down } = world();
    const g = await b.briefing({ id: "g", name: "Chief of Staff - Grok" }), c = await b.briefing({ id: "c", name: "Claude" });
    assert.deepEqual(g.tasks.map((t: { task: string }) => t.task), ["nexus-prime-ai-os#7", "harbor-edge#287"]); assert.deepEqual(c.tasks.map((t: { task: string }) => t.task), ["nexus-prime-ai-os#9", "harbor-edge#9"]);
    assert.ok(g.changes.some((x: { what: string }) => x.what === "harbor-edge#285 merged: Planted text")); assert.doesNotMatch(JSON.stringify([g, c]), /Secret floor|Private words/);
    assert.match(await b.briefingText({ id: "g", name: "Chief of Staff - Grok" }), /harbor-edge#287 Check back later/);
    assert.equal((await b.clock({ id: "c", name: "Claude" }, { do: "out", task: "#9", done: "a", next: "b", to: "Grok" })).to.id, "g", "a person called Grok is not the agent");
    assert.equal((await b.briefing({ id: "g", name: "Chief of Staff - Grok" })).handovers.length, 1);
    down(); const d = await b.briefing({ id: "g", name: "Chief of Staff - Grok" }); assert.equal(d.tasks, null); assert.equal(d.changes, null); assert.equal(d.handovers.length, 1, "what Harbor keeps itself still shows");
  });
  test("asked in a thread, it is a command and decides nothing", () => { for (const t of ["clock in", "Clock in.", "briefing"]) assert.deepEqual(repoCommand(`@LLD Agent ${t}`, "LLD Agent"), { kind: "clockin" }); assert.notEqual(repoCommand("@LLD Agent clock in the new clerk", "LLD Agent")?.kind, "clockin"); });
});

describe("the door", () => {
  const calls: unknown[] = [];
  const env = (member: object | null) => ({ APEX_DOMAIN: "s.e.com", AGENT_ORG: "lld-team", WEB_DOMAIN: "app.e.com",
    HARBOR: { testFetch: async (r: Request) => (new URL(r.url).pathname === "/v1/me" && member ? Response.json({ member }) : new Response("no", { status: 401 })) },
    INTAKE: { idFromName: () => "x", get: () => ({ briefing: async (...a: unknown[]) => { calls.push(a); return { version: "v" }; }, clock: async (...a: unknown[]) => { calls.push(a); return { status: 200, ok: true, text: "ok" }; } }) } }) as never;
  const hit = (member: object | null, init: RequestInit = {}, q = "") => worker.fetch(new Request(`https://lld-team.s.e.com/api/v1/briefing${q}`, init), env(member), { waitUntil() {}, passThroughOnException() {} } as never);
  test("an agent's key only: no key, a person, a cookie alone and a bad body are refused", async () => {
    const key = { Authorization: "Bearer rbk_x" }, bot = { id: "g", displayName: "Grok", ownerId: "u" };
    assert.equal((await hit(bot)).status, 401); assert.equal((await hit(bot, { headers: { Cookie: "s=1", Origin: "https://app.e.com" } })).status, 401); assert.equal((await hit(null, { headers: key })).status, 401);
    assert.equal((await hit({ id: "u", displayName: "Connor" }, { headers: key })).status, 403); assert.equal(calls.length, 0);
    assert.equal((await hit(bot, { headers: key }, "?version=v1&rules=r1")).status, 200); assert.deepEqual(calls[0], [{ id: "g", name: "Grok" }, { version: "v1", rules: "r1" }]);
    for (const body of ["", "[]", "nope", JSON.stringify({ do: "x".repeat(7000) })]) assert.equal((await hit(bot, { method: "POST", headers: key, body })).status, 400); assert.equal((await hit(bot, { method: "PUT", headers: key, body: "{}" })).status, 405);
    assert.equal((await hit(bot, { method: "POST", headers: key, body: JSON.stringify({ do: "in", task: "#1", id: "someone-else" }) })).status, 200); assert.deepEqual((calls[1] as unknown[])[0], { id: "g", name: "Grok" }, "it is always the key's own agent");
  });
});

describe("the seat's commands", () => {
  const run = async (args: string[]) => {
    const got: { m: string; p: string; b: any }[] = [];
    const srv = createServer(async (q, r) => { let raw = ""; for await (const c of q) raw += c; got.push({ m: q.method!, p: q.url!, b: raw ? JSON.parse(raw) : null }); r.setHeader("content-type", "application/json");
      r.end(JSON.stringify(q.url === "/v1/spaces" ? { spaces: [{ id: "s1", name: "team" }] } : q.url!.endsWith("/messages") ? { invocations: [] } : q.method === "POST" ? { ok: true, text: "Clocked out.", note: 4, ...(JSON.parse(raw).to ? { to: { id: "g", name: "Grok" } } : {}) } : { you: "Grok", at: "2026-12-30T12:00:00.000Z", version: "v", rules: ["Be kind"], tasks: [{ task: "harbor-edge#1", title: "T", url: "u" }], handovers: [{ id: 4, task: "x", from: "Claude", done: "d", next: "n", why: "w" }], changes: [], since: "y" })); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const c = spawn(process.execPath, ["scripts/harbor-seat.mjs", ...args], { env: { ...process.env, HARBOR_SEAT_URL: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, HARBOR_SEAT_KEY: "k", NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } });
    let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d)); const code = await new Promise<number>((r) => c.on("close", r)); srv.close(); return { out, code, got };
  };
  test("brief reads, in and out write, and --to wakes one agent", async () => {
    const b = await run(["brief"]); assert.equal(b.code, 0, b.out); assert.match(b.out, /My open tasks: \n {2}harbor-edge#1 T u/); assert.match(b.out, /4\. x from Claude\n {5}done: d\n {5}next: n/); assert.deepEqual(b.got.map((g) => g.m), ["GET"]);
    assert.deepEqual((await run(["in", "158"])).got[0]!.b, { do: "in", task: "#158" }); assert.deepEqual((await run(["in", "--take", "4"])).got[0]!.b, { do: "in", take: 4 }); assert.deepEqual((await run(["finish", "4"])).got[0]!.b, { do: "finish", note: 4 }); assert.deepEqual((await run(["finish"])).got[0]!.b, { do: "finish" });
    const o = await run(["out", "--done", "half", "--next", "tests", "--to", "grok"]); assert.equal(o.code, 0, o.out); assert.deepEqual(o.got[0]!.b, { do: "out", done: "half", next: "tests", to: "grok" });
    assert.match(o.got.at(-1)!.b.body, /^\[@Grok\]\(#member:g\) hand-over 4/); assert.doesNotMatch(o.got.at(-1)!.b.body, /half|tests/);
    const q = await run(["out", "--done", "half", "--next", "tests"]); assert.equal(q.got.length, 1, "no name, no message");
  });
});
