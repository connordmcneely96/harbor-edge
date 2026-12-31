// The Sprints screen (runway 293 / 649K): the private list, who may read it, and a person's approval.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.ts";
import { IntakeBrain } from "../src/intake.ts";
import { approvedLine, buildsByRunway, liveUpTo, mergesByWeek, parseSprintList, pullsByRunway, settle, stateNow, stillWaiting, tally, whyNotApprovable } from "../src/sprint-list.ts";
// @ts-expect-error plain JS module
import { pickSprints, stateOf, tallyOf } from "../harbor-app/sprints.js";
// @ts-expect-error plain JS module
import { percent, started } from "../harbor-app/progress.js";

const sp = (id: string, o: object = {}) => ({ id, title: "Sprint " + id, group: "harbor", section: "K", status: "todo", ...o });
const LIST = { asOf: "2026-12-28", groups: [["harbor", "Harbor MVP"], ["master", "Master plan"]], sprints: [sp("264", { todo: ["One read-only call"] }), sp("268", { atlas: 1 }), sp("29p", { status: "done" }), sp("P9", { group: "master", section: "Phase 2", status: "skip" })] };
const issue = (number: number, title: string, o: object = {}) => ({ number, title, html_url: "https://github.com/o/harbor-edge/issues/" + number, state: "open", labels: [], created_at: "2026-12-28T07:00:00Z", ...o });

describe("sprint list rules", () => {
  test("a broken file is refused whole", () => {
    assert.equal(parseSprintList(JSON.stringify(LIST)).sprints.length, 4);
    for (const bad of ["", "[]", "{}", '{"groups":[],"sprints":[]}', JSON.stringify({ ...LIST, sprints: [sp("1"), sp("1")] }), JSON.stringify({ ...LIST, sprints: [{ id: "1" }] })]) assert.throws(() => parseSprintList(bad));
  });
  test("builds are matched by the number in the title: parts are one sprint, a comma list is several, pull requests don't count", () => {
    const b = buildsByRunway([
      issue(249, "Loop limit (runway 268, part 1)", { labels: [{ name: "building" }] }), issue(251, "Flags (runway 268, part 2)", { labels: ["ready"] }),
      issue(155, "Notes (runway 67, 88)", { state: "closed", state_reason: "completed" }), issue(253, "Loop limit (runway 268, part 1)", { pull_request: {} }), issue(9, "No number"), null,
    ]);
    assert.deepEqual(b["268"]!.map((x) => [x.number, x.state]), [[251, "ready"], [249, "building"]]);
    assert.equal(b["67"]![0]!.state, "merged");
    assert.equal(b["88"]!.length, 1);
    assert.equal(b["1"], undefined);
    assert.deepEqual(buildsByRunway(undefined), {});
  });
  test("done, set aside and already open sprints can't be approved", () => {
    const [a, , done, skip] = LIST.sprints as never[];
    assert.equal(whyNotApprovable(a!, undefined), null);
    assert.match(whyNotApprovable(done!, undefined)!, /done already/);
    assert.match(whyNotApprovable(skip!, undefined)!, /set this one aside/);
    assert.match(whyNotApprovable(a!, buildsByRunway([issue(300, "x (runway 264)")])["264"])!, /#300 is already open/);
    assert.equal(whyNotApprovable(a!, buildsByRunway([issue(300, "x (runway 264)", { state: "closed" })])["264"]), null);
  });
  test("an approval waits until a build is opened after it; unknown builds keep it waiting", () => {
    const a = { "264": { by: "Connor", at: "2026-12-28T08:00:00Z", title: "t" } };
    const at = (t: string) => buildsByRunway([issue(300, "x (runway 264)", { created_at: t })]);
    assert.deepEqual(Object.keys(stillWaiting(a, at("2026-12-28T07:00:00Z"))), ["264"]);
    assert.deepEqual(Object.keys(stillWaiting(a, at("2026-12-28T09:00:00Z"))), []);
    assert.deepEqual(Object.keys(stillWaiting(a, null)), ["264"]);
    assert.match(approvedLine(a), /264 \(Connor, 2026-12-28\)/);
    assert.match(approvedLine({}), /none waiting/);
  });
});

function world(env: object = {}) {
  const db = new DatabaseSync(":memory:");
  const exec = (q: string, ...a: unknown[]) => { const st = db.prepare(q); const rows = /^\s*(SELECT|WITH)\b/i.test(q) ? (st.all(...(a as never[])) as Record<string, unknown>[]) : (st.run(...(a as never[])), []); return { toArray: () => rows, one: () => rows[0]! }; };
  const kv = new Map<string, unknown>();
  const storage = { sql: { exec }, list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => structuredClone(kv.get(k)), put: async (k: string, v: unknown) => void kv.set(k, structuredClone(v)), delete: async (k: string) => kv.delete(k), getAlarm: async () => null, setAlarm: async () => {}, list: async () => new Map(kv) };
  const w = { text: JSON.stringify(LIST) as string | null, issues: [] as unknown[] | null, asked: [] as string[] };
  const mk = () => {
    const b = new IntakeBrain({ blockConcurrencyWhile: (f: () => unknown) => f(), storage } as never, { INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/private", BUILD_REPOS: "o/harbor-edge", ...env } as never) as any;
    b.gh = async (_m: string, path: string) => {
      w.asked.push(path);
      if (path.includes("/contents/")) { if (w.text === null) throw new Error("GitHub GET → 404"); return { content: Buffer.from(w.text, "utf8").toString("base64") }; }
      if (w.issues === null) throw new Error("GitHub 502");
      return path.includes("harbor-edge") ? w.issues : [];
    };
    return b;
  };
  return { w, mk, kv };
}

describe("sprints in Harbor's brain", () => {
  test("the list comes from the private repo, and failed issue reads say unknown", async () => {
    const { w, mk } = world();
    const d = await mk().sprintList();
    assert.equal(d.sprints.length, 4);
    assert.ok(w.asked[0]!.startsWith("/repos/o/private/contents/plans/sprint-list.json"));
    w.issues = null;
    assert.equal((await mk().sprintList()).builds, null);
  });
  test("a missing file throws the first time; later the last good list stays", async () => {
    const { w, mk } = world();
    const b = mk();
    await b.sprintList();
    w.text = null; b.sprintFile.at = 0;
    assert.equal((await b.sprintList()).sprints.length, 4);
    await assert.rejects(mk().sprintList());
  });
  test("approve, approve again, restart, take back; the status line follows; nothing is filed", async () => {
    const { w, mk } = world({ HARBOR_ADMINS: "Connor" });
    const b = mk();
    assert.equal((await b.approveSprint("264", "approve", "m9", "Pat")).status, 403);
    const r = await b.approveSprint("264", "approve", "m1", "connor");
    assert.equal(r.ok, true);
    assert.equal((await b.approveSprint("264", "approve", "m1", "Connor")).text, "Already approved by connor.");
    assert.match(await mk().statusLine(), /waiting for a build: 264 \(connor/);
    assert.equal((await b.approveSprint("29p", "approve", "m1", "Connor")).status, 409);
    assert.equal((await b.approveSprint("nope", "approve", "m1", "Connor")).status, 404);
    assert.equal((await b.approveSprint("264", "undo", "m1", "Connor")).ok, true);
    assert.deepEqual((await b.sprintList()).approved, {});
    assert.ok(w.asked.every((p) => !p.includes("comments")));
  });
  test("a second slice can be approved after the first one was built", async () => {
    const { w, mk } = world();
    w.issues = [issue(300, "x (runway 264)", { state: "closed", state_reason: "completed" })];
    assert.equal((await mk().approveSprint("264", "approve", "m1", "Connor")).ok, true);
  });
});

describe("the two routes", () => {
  const org = "https://lld-team.spaces.example.com", ORIGIN = "https://app.example.com";
  const people: Record<string, object> = { connor: { id: "m1", displayName: "Connor" }, robot: { id: "m3", displayName: "Robot", kind: "agent" }, owned: { id: "m4", displayName: "Grok", ownerId: "m1" } };
  let calls: unknown[][]; let env: object;
  beforeEach(() => {
    calls = [];
    env = { APEX_DOMAIN: "spaces.example.com", AGENT_ORG: "lld-team", WEB_DOMAIN: "app.example.com",
      HARBOR: { testFetch: async (r: Request) => { const who = /who=(\w+)/.exec(r.headers.get("cookie") ?? "")?.[1]; return who && people[who] ? Response.json({ member: people[who] }) : new Response("no", { status: 401 }); } },
      INTAKE: { idFromName: (n: string) => n, get: () => ({ sprintList: async () => LIST, approveSprint: async (...a: unknown[]) => { calls.push(a); return { status: 200, ok: true, text: "Approved.", approval: { by: "Connor", at: "x", title: "t" } }; } }) } };
  });
  const call = (path: string, who: string | null, init: RequestInit = {}) => worker.fetch(new Request(org + path, { ...init, headers: { Origin: ORIGIN, ...(who ? { cookie: `who=${who}` } : {}), ...(init.headers as object) } }), env as never, { waitUntil() {} } as never);
  const post = (who: string | null, body: unknown, headers: object = {}) => call("/api/v1/sprints/approve", who, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } as never });

  test("only a signed-in person reads the plans", async () => {
    const ok = await call("/api/v1/sprints", "connor");
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("cache-control")!, /no-store/);
    assert.equal(((await ok.json()) as typeof LIST).sprints.length, 4);
    for (const [who, status] of [[null, 401], ["robot", 403], ["owned", 403]] as const) {
      const r = await call("/api/v1/sprints", who);
      assert.equal(r.status, status);
      assert.doesNotMatch(await r.text(), /Sprint 264/);
    }
    assert.equal((await call("/api/v1/sprints", "connor", { method: "POST" })).status, 405);
  });
  test("approving takes a person, our own page and JSON", async () => {
    assert.equal((await post("connor", { id: "264", action: "approve" })).status, 200);
    assert.deepEqual(calls, [["264", "approve", "m1", "Connor"]]);
    const refused: [Promise<Response>, number][] = [
      [post(null, { id: "264", action: "approve" }), 401], [post("robot", { id: "264", action: "approve" }), 403],
      [post("connor", { id: "264", action: "approve" }, { Origin: "https://evil.example" }), 403], [post("connor", { id: "264", action: "approve" }, { "content-type": "text/plain" }), 415],
      [post("connor", { id: "264", action: "approve" }, { Authorization: "Bearer rbk_x" }), 403], [post("connor", { id: "264", action: "build" }), 400], [post("connor", { id: 264, action: "approve" }), 400],
      [post("connor", { id: "x".repeat(41), action: "approve" }), 400], [post("connor", ["264"]), 400], [call("/api/v1/sprints/approve", "connor"), 405],
    ];
    for (const [r, status] of refused) assert.equal((await r).status, status);
    assert.equal(calls.length, 1);
    // The "done by themselves" switch: a person only, and only its two values.
    for (const [who, rule, status] of [[null, "live", 401], ["robot", "live", 403], ["owned", "person", 403], ["connor", "always", 400], ["connor", undefined, 400]] as const) assert.equal((await post(who, { action: "rule", rule })).status, status);
  });
});

describe("Sprints screen", () => {
  const data = { ...LIST, builds: { "268": [{ number: 1, state: "building", url: "" }] }, approved: { "264": { by: "Connor" } } };
  const ids = (o: object) => pickSprints(data, { group: "harbor", show: "open", query: "", ...o }).flatMap((g: { sprints: { id: string }[] }) => g.sprints.map((s) => s.id));
  test("filters and search", () => {
    assert.deepEqual(ids({}), ["264", "268"]);
    assert.deepEqual(ids({ show: "all" }), ["264", "268", "29p"]);
    assert.deepEqual(ids({ show: "atlas" }), ["268"]);
    assert.deepEqual(ids({ group: "master", show: "approved" }), ["264"]);
    assert.deepEqual(ids({ query: "#264" }), ["264"]);
    assert.deepEqual(ids({ query: "READ-only call" }), ["264"]);
    assert.deepEqual(ids({ query: "phase 2" }), ["P9"]);
    assert.deepEqual(pickSprints(null, { group: "harbor", show: "all", query: "" }), []);
  });
  test("the state shown", () => {
    assert.equal(stateOf(LIST.sprints[0], data.builds, data.approved).label, "Approved");
    assert.equal(stateOf(LIST.sprints[1], data.builds, data.approved).label, "Building");
    assert.equal(stateOf(LIST.sprints[2], null, null).label, "Done");
  });
  test("no new tab, nothing drawn as HTML, and the plans are not in this public repo", () => {
    const read = (f: string) => readFileSync(new URL("../harbor-app/" + f, import.meta.url), "utf8");
    assert.equal((read("index.html").match(/data-tab="/g) || []).length, 5);
    assert.doesNotMatch(read("sprints.js"), /innerHTML|insertAdjacentHTML/);
    assert.throws(() => readFileSync(new URL("../plans/sprint-list.json", import.meta.url)));
  });
});

describe("the map follows GitHub (294)", () => {
  const s = (status: string, id = "268") => ({ id, title: "t", group: "harbor", section: "K", status });
  const pr = (title: string, o: object = {}) => ({ number: 1, title, state: "closed", merged_at: "2026-12-29T18:00:00Z", html_url: "https://github.com/o/r/pull/1", ...o });
  const at = (status: string, prs: object[], o: object = {}) => stateNow(s(status), { seenAt: "2026-12-29T16:30:00Z", pulls: pullsByRunway("o/r", prs)["268"], ...o });
  test("a merge moves a sprint, never to done; an older merge is already in the plan", () => {
    assert.equal(at("todo", [pr("x (runway 268)")]), "built");
    assert.equal(at("todo", [pr("x (runway 268, part 1)")]), "part");
    assert.equal(at("todo", [pr("x (runway 268)", { merged_at: "2026-12-29T16:00:00Z" })]), "todo");
    assert.equal(at("todo", [pr("x (runway 268)", { merged_at: null })]), "todo", "closed without a merge");
    assert.equal(at("built", [pr("fix, part 2 (runway 268)")]), "built", "never backwards");
    assert.equal(at("todo", [pr("x (runway 268)")], { seenAt: undefined }), "todo");
    assert.equal(at("skip", [pr("x (runway 268)", { state: "open", merged_at: null })]), "skip");
  });
  test("the last part finishes a sprint; part 1 alone, a slice, and part 2 of 3 do not (30 Dec: 30 merges, the bar stood still)", () => {
    const one = pr("a (runway 268, part 1)"), two = pr("b (runway 268, part 2)");
    assert.equal(at("todo", [one, two]), "built");
    assert.equal(at("part", [two]), "built", "part 1 was merged before the plan's last check");
    assert.equal(at("todo", [one]), "part");
    assert.equal(at("part", [pr("Catalog, first slice (runway 268)")]), "part");
    assert.equal(at("todo", [one, pr("b (runway 268, part 2 of 3)")]), "part");
    assert.equal(at("todo", [pr("a (runway 268, part 1 of 3)"), two]), "part", "three were promised");
    assert.equal(at("todo", [one, pr("b (runway 268, part 2)", { merged_at: null })]), "part", "part 2 was closed, not merged");
  });
  test("one pull request for several sprints: a part belongs to its own group, an issue number is not a sprint", () => {
    const got = pullsByRunway("o/r", [pr("Outbox (runway 39, part 1; 92, 101)"), pr("Charter check, part 1 (runway 87, #348)"), pr("Who checks (runway 66 and 74, part 1)")]);
    assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v[0]!.part])), { 39: true, 66: true, 74: true, 87: true, 92: false, 101: false });
  });
  test("the headline says what has started, not only what is built", () => {
    assert.equal(started({ doing: 42, total: 280 }), "built, 15% in progress");
    assert.equal(started({ doing: 0, total: 280 }), "built");
    assert.equal(started(null), "built");
  });
  test("open work shows; a person's word wins", () => {
    assert.equal(at("part", [pr("x (runway 268)", { state: "open", merged_at: null })]), "review");
    assert.equal(at("todo", [], { builds: [{ number: 1, url: "", state: "building", at: "" }] }), "building");
    assert.equal(at("todo", [], { builds: [{ number: 1, url: "", state: "waiting", at: "" }] }), "todo");
    assert.equal(at("built", [pr("x (runway 268)", { state: "open", merged_at: null })], { confirmed: true }), "done");
  });
  test("the piles add up, set-aside work is in none, and weeks start on Monday", () => {
    const t = tally(["done", "built", "part", "review", "building", "todo", "hold", "skip"]);
    assert.deepEqual(t, { done: 1, built: 1, doing: 3, left: 2, total: 7 });
    const w = mergesByWeek([pr("a"), pr("b", { merged_at: "2026-12-27T23:59:00Z" }), pr("c", { merged_at: null }), pr("d", { merged_at: "2020-01-01T00:00:00Z" })], Date.parse("2026-12-29T20:00:00Z"), 3);
    assert.deepEqual(w, [{ start: "2026-12-14", merged: 0 }, { start: "2026-12-21", merged: 1 }, { start: "2026-12-28", merged: 1 }]);
    assert.equal(percent({ done: 1, built: 1, total: 8 }), "25%");
    assert.equal(percent({ done: 0, built: 1, total: 265 }), "0.4%");
    assert.equal(percent({ done: 0, built: 0, total: 0 }), "0%");
  });
  test("the screen counts the same way the server does", () => {
    const all = ["done", "built", "part", "review", "building", "todo", "hold", "skip"];
    assert.deepEqual(tallyOf(all.map((x, i) => s(x, String(i))), null), tally(all as never));
  });
  test("I saw it work: built only, by a person, can be taken back, and survives a restart", async () => {
    const { w, mk } = world({ HARBOR_ADMINS: "Connor" });
    w.issues = [];
    const d = JSON.parse(w.text!); d.seenAt = "2026-12-29T16:30:00Z"; d.sprints[0].status = "built"; w.text = JSON.stringify(d);
    const id = d.sprints[0].id, b = mk();
    assert.equal((await b.confirmSprint(id, true, "m9", "Pat")).status, 403);
    assert.equal((await b.confirmSprint(d.sprints[1].id, true, "m1", "Connor")).status, 409);
    assert.equal((await b.confirmSprint(id, true, "m1", "Connor")).ok, true);
    assert.equal((await mk().sprintList()).states[id], "done");
    assert.match(await mk().statusLine(), /Seen working, plan to update: /);
    assert.equal((await b.confirmSprint(id, false, "m1", "Connor")).ok, true);
    assert.equal((await b.sprintList()).states[id], "built");
    assert.equal((await b.confirmSprint("29p", false, "m1", "Connor")).status, 409, "the plan's own done stays");
  });
  test("progress carries counts and no sprint text; unreadable pull requests are said, not guessed", async () => {
    const { w, mk } = world();
    const p = await mk().sprintProgress();
    assert.equal(p.github, true);
    assert.doesNotMatch(JSON.stringify(p), /Sprint 264/);
    w.issues = null;
    const q = await mk().sprintProgress();
    assert.deepEqual([q.github, q.weeks], [false, null]);
  });
});

describe("done by itself once live (Connor, 30 Dec)", () => {
  const seenAt = "2026-12-29T16:30:00Z", R = "o/harbor-edge";
  const pr = (at: string, title = "x (runway 264)") => ({ number: 1, title, state: "closed", merged_at: at, html_url: "u" });
  const go = (o: { rule?: "live" | "person"; live?: Record<string, string>; at?: string; broken?: string; state?: "built" | "part" | "done" }) =>
    settle(o.state ?? "built", { rule: o.rule ?? "live", live: o.live ?? { [R]: "2026-12-30T12:00:00Z" }, seenAt, pulls: o.at ? pullsByRunway(R, [pr(o.at)])["264"] : [], ...(o.broken ? { broken: { by: "Kurt", at: o.broken, title: "t" } } : {}) });
  test("merged and live is done; merged after the deploy began, part built, or deploys that can't be read are not", () => {
    assert.equal(go({ at: "2026-12-30T11:00:00Z" }), "done");
    assert.equal(go({ at: "2026-12-30T12:00:01Z" }), "built");
    assert.equal(go({ at: "2026-12-30T11:00:00Z", live: {} }), "built");
    assert.equal(go({ at: "2026-12-30T11:00:00Z", live: { "o/other": "2027-01-01T00:00:00Z" } }), "built", "another repo's deploy says nothing");
    assert.equal(go({ at: "2026-12-30T11:00:00Z", state: "part" }), "part");
    assert.equal(go({}), "done", "built in the plan, and a deploy ran after the plan was checked");
    assert.equal(go({ live: { [R]: "2026-12-29T10:00:00Z" } }), "built");
  });
  test("with the setting off a person decides; 'it doesn't work' holds until something newer is live", () => {
    assert.equal(go({ at: "2026-12-30T11:00:00Z", rule: "person" }), "built");
    assert.equal(go({ state: "done", rule: "person" }), "done");
    assert.equal(go({ at: "2026-12-30T11:00:00Z", broken: "2026-12-30T11:30:00Z" }), "built");
    assert.equal(go({ at: "2026-12-30T11:00:00Z", broken: "2026-12-30T10:00:00Z" }), "done");
  });
  test("a deploy counts from its start; a failed one doesn't; after a rollback the later ones stop counting", () => {
    const run = (created_at: string, conclusion = "success") => ({ created_at, conclusion });
    const runs = [run("2026-12-30T12:00:00Z", "failure"), run("2026-12-30T10:00:00Z"), run("2026-12-29T10:00:00Z")];
    assert.equal(liveUpTo(runs, "2026-12-30T10:04:00Z"), "2026-12-30T10:00:00.000Z");
    assert.equal(liveUpTo(runs, "2026-12-29T10:04:00Z"), "2026-12-29T10:00:00.000Z");
    assert.equal(liveUpTo(runs), "2026-12-30T10:00:00.000Z");
    for (const bad of [null, {}, [], [run("nonsense")]]) assert.equal(liveUpTo(bad), null);
    assert.equal(liveUpTo(runs, "nonsense"), null);
  });
  test("in Harbor: live turns it done, a person can say it doesn't work and take that back, the switch is kept and admins only", async () => {
    const { w, mk } = world({ HARBOR_ADMINS: "Connor", CF_VERSION_METADATA: { id: "v", timestamp: "2026-12-30T12:05:00Z" } });
    const d = JSON.parse(w.text!); d.seenAt = seenAt; d.sprints[0].status = "built"; w.text = JSON.stringify(d); w.issues = [];
    const id = d.sprints[0].id, state = async () => (await mk().sprintList()).states[id];
    assert.equal(await state(), "done", "the runs can't be read here, so ten minutes before this version");
    assert.equal((await mk().breakSprint(id, "m9", "Pat")).status, 403);
    assert.equal((await mk().breakSprint(d.sprints[2].id, "m1", "Connor")).status, 409, "the plan's own done");
    assert.equal((await mk().breakSprint(id, "m1", "Connor")).ok, true);
    assert.equal(await state(), "built");
    assert.equal((await mk().confirmSprint(id, true, "m1", "Connor")).ok, true);
    assert.equal(await state(), "done");
    assert.equal((await mk().setDoneRule("person", "m9", "Pat")).status, 403);
    assert.equal((await mk().confirmSprint(id, false, "m1", "Connor")).ok, true);
    assert.equal((await mk().setDoneRule("person", "m1", "Connor")).ok, true);
    assert.equal(await state(), "built");
    assert.equal((await mk().sprintProgress()).rule, "person");
    const blind = world(); blind.w.text = w.text; blind.w.issues = [];
    assert.equal((await blind.mk().sprintList()).states[id], "built", "no version time: not known, so not done");
  });
});
