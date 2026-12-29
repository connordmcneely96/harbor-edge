// The Sprints screen (runway 293 / 649K): the private list, who may read it, and a person's approval.
import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.ts";
import { IntakeBrain } from "../src/intake.ts";
import { approvedLine, buildsByRunway, parseSprintList, stillWaiting, whyNotApprovable } from "../src/sprint-list.ts";
// @ts-expect-error plain JS module
import { pickSprints, stateOf } from "../harbor-app/sprints.js";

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
  const storage = { sql: { exec }, get: async (k: string) => structuredClone(kv.get(k)), put: async (k: string, v: unknown) => void kv.set(k, structuredClone(v)), delete: async (k: string) => kv.delete(k), getAlarm: async () => null, setAlarm: async () => {}, list: async () => new Map(kv) };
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
