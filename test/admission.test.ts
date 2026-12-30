// Runway 38 (633E): money, risk and the review queue, checked before a build starts.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { QUEUE_LIMIT, admit, checkMoney, effortUsd, riskOf, waitingLine } from "../src/admission.ts";

const ok = { money: { billing: "subscription" as const, effort: "M" }, risk: { reasons: [], secondYes: false }, queue: { review: 3 } };

describe("admit (pure)", () => {
  test("an ordinary card goes, and a subscription build says subscription, never $0", () => {
    const a = admit(ok);
    assert.equal(a.go, true);
    assert.match(String((a as { note?: string }).note), /subscription/);
    assert.doesNotMatch(JSON.stringify(a), /\$0/);
  });
  test("money: an API-key build with no cap waits; with room it goes; at the edge it goes; one cent short waits", () => {
    const api = { billing: "api_key" as const, effort: "M" };
    assert.equal(checkMoney({ ...api }).go, false);
    assert.equal(checkMoney({ ...api, capUsd: Number.NaN }).go, false);
    assert.equal(checkMoney({ ...api, capUsd: 10, usedUsd: 7 }).go, true); // exactly what an M build may cost
    assert.equal(checkMoney({ ...api, capUsd: 10, usedUsd: 7.01 }).go, false);
    assert.equal(checkMoney({ ...api, capUsd: 10, usedUsd: 0.1 + 0.2 + 6.7 }).go, true); // float dust
    assert.equal(effortUsd("zzz"), effortUsd("L"));
  });
  test("risk: waits for a second yes and says why", () => {
    const w = admit({ ...ok, risk: { reasons: ["sign-in"], secondYes: false } });
    assert.deepEqual([w.go, (w as { kind: string }).kind], [false, "risk"]);
    assert.match((w as { reason: string }).reason, /sign-in.*second yes/);
    assert.equal(admit({ ...ok, risk: { reasons: ["sign-in"], secondYes: true } }).go, true);
  });
  test("queue: above 10 waits, 10 goes, unknown blocks nothing and says so", () => {
    assert.equal(admit({ ...ok, queue: { review: QUEUE_LIMIT } }).go, true);
    const w = admit({ ...ok, queue: { review: 12 } });
    assert.match((w as { reason: string }).reason, /12 pull requests/);
    const u = admit({ ...ok, queue: { review: null } });
    assert.equal(u.go, true);
    assert.match(String((u as { note?: string }).note), /unknown/);
  });
  test("riskOf reads the spec and its contract, not what is out of scope", () => {
    assert.deepEqual(riskOf({ title: "Add a status line", description: "Show a count.", acceptance: ["The line shows"], evidence: ["test"] }), []);
    assert.deepEqual(riskOf({ title: "x", description: "y", acceptance: ["Edit .github/workflows/deploy.yml"], evidence: [] }), ["deploy config"]);
    assert.ok(riskOf({ title: "Sign-in with Google", description: "", acceptance: [], evidence: [] }).includes("sign-in"));
    assert.ok(riskOf({ title: "x", description: "", acceptance: [], evidence: [], contracts: "// ALTER TABLE items ADD COLUMN x" }).includes("a database change"));
    assert.ok(riskOf({ title: "x", description: "Change the merge rules", acceptance: [], evidence: [] }).includes("merge or approval rules"));
    assert.deepEqual(riskOf({ title: "x", description: "Show it.\nOut of scope:\n- deploy config, sign-in, secrets", acceptance: [], evidence: [] }), []);
    assert.deepEqual(riskOf(null), []);
    assert.deepEqual(riskOf({ title: "Show a count", description: "Never log a secret. It doesn't touch deploy.yml or sign-in.", acceptance: ["No secrets in the output", "Works without a password"], evidence: [] }), [], "ruled out is not touched");
    for (const t of ["Rotate the API key", "Read GROK_WAKE_KEY", "Store an Access token"]) assert.deepEqual(riskOf({ title: t, description: "", acceptance: [], evidence: [] }), ["keys"], t);
    assert.deepEqual(riskOf({ title: "Sort by item_key", description: "", acceptance: [], evidence: [] }), []);
    assert.deepEqual(riskOf({ title: "x", description: "No colour changes. Add a column to items.", acceptance: ["No typos, and the API key is rotated"], evidence: [] }), ["keys", "a database change"]);
    assert.deepEqual(riskOf({ title: "Zoë's \u0000 ☃ 名前 card", description: "𝔘𝔫𝔦𝔠𝔬𝔡𝔢", acceptance: "not a list" as never, evidence: [] }), []);
  });
  test("the status line shows only while something waits", () => {
    assert.equal(waitingLine([]), "");
    assert.equal(waitingLine([{ kind: "queue", detail: "12" }, { kind: "risk" }]), "Waiting to start: 2 (1 review queue at 12, 1 needs a second yes)");
  });
});

// ── the Worker: a planted build, GitHub stubbed ────────────────────────────────────
const plain = { title: "Add a thing", description: "Do it well", acceptance: ["It shows the thing on the screen", "A test covers it"], evidence: ["test output"], effort: "S", lane: "engine", priority: "P1", session: "S6", source: "x", node_ids: [], reuse: "none", kind: "story" };
const risky = { ...plain, title: "Add sign-in with a password", acceptance: ["A user can sign in", "A test covers it"] };

function world(env: Record<string, string> = {}) {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>();
  const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } };
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string | string[]) => void [k].flat().forEach((x) => kv.delete(x)), list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com", ...env } as never) as any;
  const calls: string[] = [], said: string[] = [];
  b.ghCall = async (m: string, p: string) => { calls.push(`${m} ${p.split("?")[0]}`); if (m === "GET") return []; return { number: 5, html_url: "u" }; };
  b.openInLane = async () => 0; b.onboarded = async () => true; b.say = async (_s: string, _r: string, t: string) => void said.push(t); b.harbor = async () => ({}); b.alert = async () => []; b.gardenUpdate = async () => {}; b.sprintsRecord = async () => "recorded"; b.paused = async () => null;
  const plant = (id: string, spec: object, status = "approved", by = "Connor") => db.prepare("INSERT INTO items (id, title, status, spec, space_id, root_id, url, approved_by) VALUES (?,?,?,?,'s','r','https://x.y',?)").run(id, "T", status, JSON.stringify(spec), by);
  const queue = (n: number) => { db.exec("DELETE FROM pull_counts"); for (let i = 1; i <= n; i++) db.prepare("INSERT INTO pull_counts (repo, pr, state) VALUES ('o/r', ?, 'open')").run(i); };
  const state = (id: string) => (db.prepare("SELECT status, approved_by FROM items WHERE id = ?").get(id) as { status: string; approved_by: string });
  const filed = () => calls.filter((c) => c === "POST /repos/o/r/issues").length;
  return { b, db, kv, calls, said, plant, queue, state, filed };
}

describe("promote with the three checks", () => {
  test("an ordinary card starts exactly as before, even with the queue unknown", async () => {
    const w = world(); w.plant("a", plain);
    await w.b.promote("a", []);
    assert.equal(w.filed(), 1); assert.equal(w.state("a").status, "promoted"); assert.equal(w.said.filter((s) => /waits/.test(s)).length, 0);
    const u = world(); u.plant("a", plain);
    u.db.prepare("INSERT INTO pull_gaps (id, gaps) VALUES (1, ?)").run(JSON.stringify({ pullsFailed: ["o/r"], mergesFailed: [] })); u.queue(0); u.queue(50);
    u.db.prepare("INSERT OR REPLACE INTO pull_gaps (id, gaps) VALUES (1, ?)").run(JSON.stringify({ pullsFailed: ["o/r"], mergesFailed: [] }));
    await u.b.promote("a", []);
    assert.equal(u.filed(), 1, "an unknown queue blocks nothing");
  });
  test("queue: waits at 12 with its own reason, says it once over five runs, starts when the queue drops", async () => {
    const w = world(); w.plant("a", plain); w.queue(12);
    for (let i = 0; i < 5; i++) await w.b.promote("a", []);
    assert.equal(w.filed(), 0); assert.equal(w.state("a").status, "queued");
    assert.equal(w.said.length, 1); assert.match(w.said[0]!, /12 pull requests are waiting for review/);
    assert.match(await w.b.statusLine(), /Waiting to start: 1 \(1 review queue at 12\)/);
    w.queue(13); await w.b.promote("a", []); assert.equal(w.said.length, 1, "a changed number is not a new alert");
    w.queue(10); await w.b.promote("a", []);
    assert.equal(w.filed(), 1); assert.equal(w.state("a").status, "promoted");
    assert.doesNotMatch(await w.b.statusLine(), /Waiting to start/);
  });
  test("queue: the retry of queued cards starts it by itself", async () => {
    const w = world(); w.plant("a", plain); w.queue(11);
    await w.b.promote("a", []); w.queue(2);
    await w.b.dispatchQueued([]).catch(() => {});
    assert.equal(w.state("a").status, "promoted");
  });
  test("money: an API-key build with no cap waits; with a cap it goes and is counted; a second does not fit", async () => {
    const w = world({ HUB_CLAUDE_API_BILLING: "o/r" }); w.plant("a", { ...plain, effort: "M" }); w.plant("b", { ...plain, effort: "M", title: "Another" });
    await w.b.promote("a", []); await w.b.promote("a", []);
    assert.equal(w.filed(), 0); assert.equal(w.said.length, 1); assert.match(w.said[0]!, /no spending cap is on record/);
    const c = world({ HUB_CLAUDE_API_BILLING: "o/r", BUILD_API_CAP_USD: "5" }); c.plant("a", { ...plain, effort: "M" }); c.plant("b", { ...plain, effort: "M" });
    await c.b.promote("a", []); await c.b.promote("b", []);
    assert.equal(c.state("a").status, "promoted"); assert.equal(c.state("b").status, "queued"); assert.match(c.said.at(-1)!, /\$3\.00.*\$2\.00 is left/);
  });
  test("money: the subscription is never blocked by a number", async () => {
    const w = world({ BUILD_API_CAP_USD: "0" }); w.plant("a", { ...plain, effort: "L" });
    await w.b.promote("a", []); assert.equal(w.filed(), 1);
  });
  const people = (w: ReturnType<typeof world>) => { w.b.agentIds = async () => new Set(["m-grok"]); w.b.findItem = (id: string) => w.db.prepare("SELECT * FROM items WHERE id = ?").get(id); };
  test("risk, through the real approve command: waits, says it once, and a second yes from a person starts it (no admins set, as Harbor runs today)", async () => {
    const w = world(); people(w); w.plant("a", risky, "approved", "m-connor");
    for (let i = 0; i < 3; i++) await w.b.promote("a", []);
    await w.b.dispatchQueued([]).catch(() => {});
    assert.equal(w.filed(), 0, "the first yes is never read as the second"); assert.equal(w.said.length, 1); assert.match(w.said[0]!, /sign-in.*approve H-/);
    assert.match(await w.b.statusLine(), /Waiting to start: 1 \(1 needs a second yes\)/);
    assert.match(await w.b.approveById("a", "Grok", "m-grok"), /Only a person/);
    assert.match(await w.b.approveById("a", "someone"), /Only a person/);
    assert.equal(w.filed(), 0); assert.equal(w.state("a").approved_by, "m-connor", "a refused yes changes nothing");
    assert.match(await w.b.approveById("a", "Connor", "m-connor"), /Approved by Connor.*issue #5/);
    assert.equal(w.filed(), 1);
  });
  test("risk: with admins set, only they can give the second yes, by id or by name", async () => {
    for (const [id, name, ok] of [["m-admin", "Zoë", true], ["m-1", "CONNOR", true], ["m-2", "Kurt", false]] as const) {
      const w = world({ HARBOR_ADMINS: "connor,m-admin" }); people(w); w.plant("a", risky); await w.b.promote("a", []);
      const r = await w.b.approveById("a", name, id);
      assert.equal(w.filed(), ok ? 1 : 0, name); if (!ok) assert.match(r, /Only connor,m-admin/);
    }
  });
  test("risk: a revised spec is a new question; a yes to the old one doesn't carry over", async () => {
    const w = world(); people(w); w.plant("a", risky); await w.b.promote("a", []);
    w.queue(12); assert.match(await w.b.approveById("a", "Connor", "m-connor"), /12 pull requests/, "the yes is kept while the queue is full");
    w.db.prepare("UPDATE items SET spec = ?, status = 'approved' WHERE id = 'a'").run(JSON.stringify({ ...risky, acceptance: ["A user can sign in with a passkey and change the merge rules"] })); w.queue(0);
    await w.b.promote("a", []); await w.b.promote("a", []);
    assert.equal(w.filed(), 0); assert.equal(w.said.filter((s) => /second yes/.test(s)).length, 2, "asked once for each version");
    await w.b.approveById("a", "Connor", "m-connor"); assert.equal(w.filed(), 1);
  });
  test("two events at once file one issue; a restart in the middle keeps the notice once", async () => {
    const w = world(); w.plant("a", plain);
    await Promise.all([w.b.promote("a", []), w.b.promote("a", [])]); assert.equal(w.filed(), 1);
    const x = world(); x.plant("a", plain); x.queue(12); await x.b.promote("a", []);
    const again = new IntakeBrain({ blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: (x.b as any).ctx.storage.sql, get: async (k: string) => x.kv.get(k), put: async (k: string, v: unknown) => void x.kv.set(k, v), delete: async () => {}, list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null } } as never, { INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com" } as never) as any;
    Object.assign(again, { ghCall: async () => [], openInLane: async () => 0, onboarded: async () => true, say: async (_s: string, _r: string, t: string) => void x.said.push(t), harbor: async () => ({}), paused: async () => null });
    await again.promote("a", []); assert.equal(x.said.length, 1);
  });
  test("the pause and the lane limit still come first", async () => {
    const w = world(); w.plant("a", plain); w.queue(50); w.b.paused = async () => ({ by: "x", at: "t", reason: "" });
    await w.b.promote("a", []); assert.equal(w.said.length, 0); assert.equal(w.state("a").status, "approved");
    const l = world(); l.plant("a", plain); l.queue(50); l.b.openInLane = async () => 9;
    await l.b.promote("a", []); assert.match(l.said[0]!, /lane builds are already open/);
  });
});
