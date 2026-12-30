// #328 (runway 53, part 2): every agent's open jobs on the Bridge — waiting before working, deduplicated, plain text, private-safe.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  HUB_READ_ERROR,
  NO_AGENT_QUESTION,
  buildHubLines,
  hubBridgeLine,
  plainQuestion,
} from "../src/hub.ts";
import { IntakeBrain } from "../src/intake.ts";

describe("buildHubLines (#328)", () => {
  test("proof: one waiting job each for Claude, Grok and Antigravity gives three lines, waiting before working", () => {
    const r = buildHubLines({
      org: "lld-team",
      hub: [
        { id: "c-work", repo: "o/r", issue: 10, issue_url: "https://github.com/o/r/issues/10", space_id: "s1", root_id: "r1", state: "working", reported_at: 5000 },
        { id: "c-wait", repo: "o/r", issue: 11, issue_url: "https://github.com/o/r/issues/11", space_id: "s1", root_id: "r2", state: "waiting", reported_at: 1000, question: "Which branch?" },
      ],
      seats: [
        { id: "grok", mention: { at: 2000, issue: 21, space: "s1", root: "r3", state: "waiting", question: "Confirm scope?" }, post: null },
        { id: "gemini", mention: { at: 3000, issue: 31, space: "s1", root: "r4", state: "waiting", question: "Need API docs" }, post: null },
      ],
    });
    assert.equal(r.more, 0);
    assert.equal(r.lines.length, 4);
    assert.deepEqual(r.lines.map((l) => [l.engine, l.state, l.glyph]), [
      ["antigravity", "waiting", "⏸"],
      ["grok", "waiting", "⏸"],
      ["claude", "waiting", "⏸"],
      ["claude", "working", "🛠"],
    ]);
    assert.equal(r.lines[0]!.text, "Antigravity waits for you: Need API docs");
    assert.equal(r.lines[1]!.text, "Grok waits for you: Confirm scope?");
    assert.equal(r.lines[2]!.text, "Claude waits for you: Which branch?");
    assert.equal(r.lines[3]!.text, "Claude is building");
    // Thread link takes priority over GitHub link.
    assert.equal(r.lines[0]!.link, "/lld-team/s/s1/t/r4");
  });

  test("proof: the same job in two records gives one line, and waiting beats working", () => {
    const byIssue = buildHubLines({
      org: "o",
      hub: [{ id: "h1", repo: "o/r", issue: 328, issue_url: "https://github.com/o/r/issues/328", space_id: "s", root_id: "t1", state: "working", reported_at: 2000 }],
      seats: [{ id: "grok", mention: { at: 1000, issue: 328, space: "s", root: "t1", state: "waiting", question: "Ready?" }, post: null }],
    });
    assert.equal(byIssue.lines.length, 1);
    assert.equal(byIssue.lines[0]!.state, "waiting");
    assert.match(byIssue.lines[0]!.text, /Ready\?$/);

    const byUrl = buildHubLines({
      org: "o",
      hub: [{ id: "h1", repo: "o/r", issue_url: "https://github.com/o/r/issues/50/", state: "working", reported_at: 1000 }],
      seats: [{ id: "antigravity", mention: { at: 2000, url: "https://github.com/o/r/issues/50", state: "working" }, post: null }],
    });
    assert.equal(byUrl.lines.length, 1);

    const twoIssuesSameThread = buildHubLines({
      org: "o",
      hub: [
        { id: "h1", issue: 1, space_id: "s", root_id: "same", state: "working", reported_at: 1000 },
        { id: "h2", issue: 2, space_id: "s", root_id: "same", state: "working", reported_at: 2000 },
      ],
    });
    assert.equal(twoIssuesSameThread.lines.length, 2, "distinct issues in the same thread must not collapse");
  });

  test("proof: a question with <b>, @everyone and a link shows as plain words, clipped at 80", () => {
    const raw = "Check <b>this</b> and @everyone [docs](https://evil.example/a) https://foo.test/bar **bold** `code`";
    const clean = plainQuestion(raw);
    assert.ok(!clean.includes("<b>"));
    assert.ok(!clean.includes("</b>"));
    assert.ok(!clean.includes("@everyone"), "raw mention must be broken");
    assert.ok(clean.includes("@\u200beveryone"), "mention text stays readable as plain words");
    assert.ok(!/https?:\/\//i.test(clean), "url scheme must be stripped");
    assert.ok(!clean.includes("**") && !clean.includes("`"));

    const long = "😀".repeat(90);
    const clipped = plainQuestion(long);
    assert.equal(Array.from(clipped).length, 80);
    assert.ok(clipped.endsWith("…"));

    const line = hubBridgeLine("claude", "waiting", raw);
    assert.equal(line.glyph, "⏸");
    assert.ok(!line.text.includes("<b>"));
    assert.ok(!/https?:\/\//i.test(line.text));
  });

  test("no question on record says No question written; never invents one", () => {
    const r = buildHubLines({
      hub: [{ id: "h1", state: "waiting", reported_at: 1000 }],
      seats: [{ id: "grok", mention: { at: 2000, state: "waiting", question: "   " }, post: null }],
    });
    assert.equal(r.lines.length, 2);
    assert.equal(r.lines[0]!.text, `Grok waits for you: ${NO_AGENT_QUESTION}`);
    assert.equal(r.lines[1]!.text, `Claude waits for you: ${NO_AGENT_QUESTION}`);
  });

  test("proof: a private question is not shown to someone outside, and unknown Space is left out", () => {
    const input = {
      org: "o",
      hub: [
        { id: "priv", space_id: "dm-connor", root_id: "r1", state: "waiting", reported_at: 3000, question: "Secret payroll" },
        { id: "shared", space_id: "team", root_id: "r2", state: "waiting", reported_at: 2000, question: "Public question" },
        { id: "unknown", space_id: "mystery", root_id: "r3", state: "waiting", reported_at: 1000, question: "Where am I" },
      ],
      seats: [
        { id: "grok", mention: { at: 4000, space: "team", root: "r4", state: "waiting", private: true, question: "Marked private" }, post: null },
      ],
    };
    const outside = buildHubLines({
      ...input,
      privacy: { sharedSpaces: new Set(["team"]), privateSpaces: new Set(["dm-connor"]), viewerSpaces: new Set(["team"]) },
    });
    assert.deepEqual(outside.lines.map((l) => l.id), ["shared"]);

    const inside = buildHubLines({
      ...input,
      privacy: { sharedSpaces: new Set(["team"]), privateSpaces: new Set(["dm-connor"]), viewerSpaces: new Set(["team", "dm-connor"]) },
    });
    assert.deepEqual(inside.lines.map((l) => l.id), ["priv", "shared"]);
  });

  test("proof: eleven jobs give ten lines and more = 1", () => {
    const hub = Array.from({ length: 11 }, (_, i) => ({
      id: `job-${i}`,
      issue: 100 + i,
      state: "working",
      reported_at: 1000 + i,
      issue_url: `https://github.com/o/r/issues/${100 + i}`,
    }));
    const r = buildHubLines({ hub });
    assert.equal(r.lines.length, 10);
    assert.equal(r.more, 1);
    assert.equal(r.lines[0]!.id, "job-10", "newest first");
    assert.equal(r.lines[9]!.id, "job-1");
  });

  test("proof: empty record shows nothing at all", () => {
    const r = buildHubLines({ hub: [], seats: [] });
    assert.deepEqual(r, { lines: [], more: 0 });
  });

  test("edge cases: clock edge on answered seat, odd chars in space/root, unsafe links dropped", () => {
    const r = buildHubLines({
      org: "org 1",
      hub: [{ id: "bad-url", issue_url: "javascript:alert(1)", state: "waiting", reported_at: 1000 }],
      seats: [
        { id: "grok", mention: { at: 2000, issue: 1, state: "waiting" }, post: { at: 2000 } }, // exact edge = answered
        { id: "gemini", mention: { at: 2000, issue: 2, space: "sp/a b", root: "rt?1", state: "waiting" }, post: { at: 1999 } }, // 1ms before = still open
      ],
    });
    assert.equal(r.lines.length, 2);
    const gem = r.lines.find((l) => l.engine === "antigravity")!;
    assert.equal(gem.link, "/org%201/s/sp%2Fa%20b/t/rt%3F1");
    const bad = r.lines.find((l) => l.id === "bad-url")!;
    assert.equal(bad.link, null);
  });
});

describe("IntakeBrain.bridge() agent lines (#328)", () => {
  function makeBrain(opts: { failSql?: boolean; failKv?: boolean } = {}) {
    const db = new DatabaseSync(":memory:");
    const kv = new Map<string, unknown>();
    const sql = {
      exec: (q: string, ...b: unknown[]) => {
        if (opts.failSql && /FROM hub/.test(q)) throw new Error("sqlite boom");
        const rows = db.prepare(q).all(...(b as never[])) as Record<string, unknown>[];
        return { toArray: () => rows, one: () => rows[0]! };
      },
    };
    const storage = {
      sql,
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))),
      get: async (k: string) => {
        if (opts.failKv && k.startsWith("seat:")) throw new Error("kv boom");
        return kv.get(k);
      },
      put: async (k: string, v: unknown) => void kv.set(k, v),
      delete: async (k: string) => kv.delete(k),
    };
    const env = { AGENT_ORG: "lld-team", INTAKE_GH_REPO: "o/r", PRIVATE_SPACES: "Connor" };
    const b = new (IntakeBrain as unknown as new (c: unknown, e: unknown) => Record<string, any>)({ storage, blockConcurrencyWhile: (f: () => Promise<unknown>) => f() }, env);
    let calls = 0;
    // The Space list only, and it is kept: nothing else may be asked.
    b.harbor = async (_m: string, p: string) => { if (p !== "/v1/spaces") { calls++; throw new Error("no other harbor call expected"); } return { spaces: [{ id: "team", name: "team", kind: "channel" }, { id: "mine", name: "Connor", kind: "channel" }, { id: "dm", name: "x", kind: "direct" }] }; };
    b.gh = async () => { calls++; throw new Error("no gh calls expected"); };
    b.syncBuilds = async () => null;
    b.sprintsLine = async () => null;
    b.deployLine = async () => "";
    b.ideaRepos = async () => [];
    b.openInLane = async () => 0;
    b.loopStopped = async () => null;
    b.seatReport = async () => ({ line: null, seats: [], source: "test" });
    return { b, sql, kv, calls: () => calls };
  }

  test("reads Claude hub rows and Grok/Antigravity seat records with no network calls", async () => {
    const { b, sql, kv, calls } = makeBrain();
    sql.exec("INSERT INTO hub (id, repo, issue, issue_url, space_id, root_id, state, reported_at) VALUES ('c1','o/r',1,'https://github.com/o/r/issues/1','team','root1','waiting',1000)");
    sql.exec("UPDATE hub SET question = 'Which repo?' WHERE id = 'c1'");
    const now = Date.now();
    kv.set("seat:grok:mention", { at: now - 2000, issue: 2, space: "team", root: "root2", state: "waiting", question: "Approve?" });
    kv.set("seat:gemini:mention", { at: now - 1000, issue: 3, space: "team", root: "root3", state: "working" });
    const data = await b.bridge();
    assert.equal(calls(), 0, "must make no new calls to GitHub or Rowboat");
    assert.equal(data.enginesError, undefined);
    assert.deepEqual(data.engines.map((e: any) => [e.engine, e.state, e.glyph]), [
      ["grok", "waiting", "⏸"],
      ["claude", "waiting", "⏸"],
      ["antigravity", "working", "🛠"],
    ]);
    assert.match(data.engines[1].text, /Which repo\?/, "the question on record is shown");
  });

  test("the Bridge is one answer for the whole team: a private Space, a DM and an unknown Space are left out; an old ask is not work", async () => {
    const { b, sql, kv } = makeBrain();
    for (const [i, s] of ["mine", "dm", "gone", "team"].entries()) sql.exec(`INSERT INTO hub (id, repo, issue, issue_url, space_id, root_id, state, reported_at) VALUES ('c${i}','o/r',${i + 1},'https://github.com/o/r/issues/${i + 1}','${s}','r${i}','working',1000)`);
    kv.set("seat:grok:mention", { at: Date.now() - 13 * 3_600_000, issue: 9, space: "team", root: "root9" });
    const d = await b.bridge();
    assert.deepEqual(d.engines.map((e: any) => e.id), ["c3"]);
    b.bridgeCache = null; b.harbor = async () => { throw new Error("down"); }; for (const k of Object.keys(b)) if (/cache/i.test(k) && b[k] instanceof Map) b[k].clear();
    assert.equal((await b.bridge()).enginesError, HUB_READ_ERROR, "a Space list that can't be read hides, it never shows");
  });

  test("proof: a read that fails returns Agents: could not read", async () => {
    const failKv = makeBrain({ failKv: true });
    const d1 = await failKv.b.bridge();
    assert.deepEqual(d1.engines, []);
    assert.equal(d1.enginesError, HUB_READ_ERROR);

    const failSql = makeBrain({ failSql: true });
    const d2 = await failSql.b.bridge();
    assert.deepEqual(d2.engines, []);
    assert.equal(d2.enginesError, HUB_READ_ERROR);
  });
});
