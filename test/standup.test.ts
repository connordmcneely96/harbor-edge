// #250 (runway 270): the morning standup from real records.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { buildStandup, centralDay, clean, type StandupCard, type StandupIssue, type StandupPull } from "../src/standup.ts";

const H = 3_600_000;
const D = 24 * H;
// Mon 28 Dec 2026, 7:00 Central (13:00 UTC)
const NOW = Date.parse("2026-12-28T13:00:00Z");

const pull = (o: Partial<StandupPull> & { number: number }): StandupPull => ({
  repo: "o/harbor-edge", title: "Pull " + o.number, url: "https://github.com/o/harbor-edge/pull/" + o.number, draft: false, state: "open",
  createdAt: NOW - 5 * H, mergedAt: null, checks: "success", issue: null, private: false, ...o,
});
const issue = (o: Partial<StandupIssue> & { number: number }): StandupIssue => ({
  repo: "o/harbor-edge", title: "Issue " + o.number, url: "https://github.com/o/harbor-edge/issues/" + o.number, labels: ["building"],
  createdAt: NOW - 2 * D, updatedAt: NOW - H, dueAt: null, body: "Next step: open the PR", assignees: [], ...o,
});
const card = (o: Partial<StandupCard> & { id: string }): StandupCard => ({
  title: "Card " + o.id, status: "posted", createdAt: NOW - 3 * H, private: false, issue: null, repo: null, spaceId: null, rootId: null, buildState: null, buildReason: null, ...o,
});
const input = (o: Partial<Parameters<typeof buildStandup>[0]> = {}) => ({
  now: NOW, since: NOW - D, pulls: [] as StandupPull[], issues: [] as StandupIssue[], cards: [] as StandupCard[], boardUrl: "https://x.dev/harbor/", dateLabel: "Mon, Dec 28", ...o,
});

describe("standup message", () => {
  test("a planted day renders every section in order", () => {
    const r = buildStandup(input({
      pulls: [pull({ number: 1 }), pull({ number: 2, state: "merged", mergedAt: NOW - 2 * H, checks: null }), pull({ number: 3, checks: "failure" })],
      issues: [issue({ number: 10, labels: ["building", "engine:grok"] }), issue({ number: 11, labels: ["needs-human"] })],
    }));
    const t = r.text;
    const order = ["Waiting for Connor", "Blocked", "In progress", "Done since the last standup"].map((s) => t.indexOf(s));
    assert.ok(order.every((i) => i >= 0), t);
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.match(t, /PR harbor-edge #1/);
    assert.match(t, /needs-human/);
    assert.match(t, /checks failure/);
    assert.match(t, /grok: harbor-edge #10/);
    assert.match(t, /Done since the last standup/);
    assert.equal(r.empty, false);
  });

  test("a pull request in review for 49 hours is first, with its age", () => {
    const r = buildStandup(input({
      pulls: [pull({ number: 5, createdAt: NOW - 3 * H }), pull({ number: 6, createdAt: NOW - 49 * H })],
      issues: [issue({ number: 11, labels: ["needs-human"] })],
      cards: [card({ id: "a" })],
    }));
    const lines = r.text.split("\n").filter((l) => l.startsWith("- "));
    assert.match(lines[0]!, /#6 .*49h \(2 days or more\)/);
  });

  test("exactly 48 hours counts as two days; 47 hours does not", () => {
    const at = (h: number) => buildStandup(input({ pulls: [pull({ number: 1, createdAt: NOW - h * H })] })).text;
    assert.match(at(48), /2 days or more/);
    assert.doesNotMatch(at(47), /2 days or more/);
  });

  test("a failed GitHub read says unknown and never 0", () => {
    const r = buildStandup(input({ pulls: null, issues: null, cards: [card({ id: "a" })] }));
    assert.match(r.text, /Waiting for Connor:\*\* unknown/);
    assert.match(r.text, /Done since the last standup:\*\* unknown/);
    assert.doesNotMatch(r.text, /nothing changed/);
    assert.equal(r.empty, false);
  });

  test("a private card is not named", () => {
    const r = buildStandup(input({
      cards: [card({ id: "p", title: "Secret plan title", private: true, status: "posted" }), card({ id: "q", title: "Private build", private: true, status: "promoted", issue: 20, repo: "o/harbor-edge" })],
      issues: [issue({ number: 20, title: "Private build issue" })],
      pulls: [pull({ number: 9, title: "Private PR title", private: true })],
    }));
    assert.doesNotMatch(r.text, /Secret plan title|Private build|Private PR title/);
    assert.match(r.text, /1 private card waiting/);
    assert.match(r.text, /#20 \(private card\)/);
  });

  test("an empty day is one line", () => {
    const r = buildStandup(input());
    assert.equal(r.text.split("\n").length, 1);
    assert.match(r.text, /nothing changed since yesterday/);
    assert.equal(r.empty, true);
  });

  test("blocked with no reason says no reason written", () => {
    const r = buildStandup(input({ issues: [issue({ number: 30, labels: ["blocked"], body: "" })] }));
    assert.match(r.text, /#30 .*: no reason written/);
  });

  test("stale work is named, and the owning thread gets one note without a mention", () => {
    const r = buildStandup(input({
      issues: [
        issue({ number: 40, updatedAt: NOW - 3 * D, body: "" }),
        issue({ number: 41, dueAt: NOW - D }),
        issue({ number: 42, body: "" }),
        issue({ number: 43, updatedAt: NOW - 3 * D + 1, body: "Next step: x" }),
      ],
      cards: [card({ id: "c40", status: "promoted", issue: 40, repo: "o/harbor-edge", spaceId: "sp", rootId: "rt" })],
    }));
    assert.match(r.text, /#40 .*no news for 3d, no next step written/);
    assert.match(r.text, /#41 .*past its date/);
    assert.match(r.text, /#42 .*no next step written/);
    assert.doesNotMatch(r.text.split("\n").find((l) => l.includes("#43"))!, /⚠/);
    assert.deepEqual(r.notes.map((n) => n.key), ["o/harbor-edge#40"]);
    assert.doesNotMatch(r.notes[0]!.body, /@/);
  });

  test("agent state: working, waiting, idle only from real tasks", () => {
    const r = buildStandup(input({
      issues: [issue({ number: 1, labels: ["building", "engine:grok"] }), issue({ number: 2, labels: ["ready", "engine:gemini"] })],
    }));
    assert.match(r.text, /Agents: gemini waiting · grok working/);
  });

  test("ten lines at most, then and N more with the board link", () => {
    const pulls = Array.from({ length: 20 }, (_, i) => pull({ number: 100 + i }));
    const lines = buildStandup(input({ pulls })).text.split("\n");
    assert.equal(lines.length, 11);
    assert.match(lines[10]!, /^… and \d+ more · \[board\]\(https:\/\/x\.dev\/harbor\/\)$/);
  });

  test("odd characters in titles stay on one line and make no mention or link", () => {
    const r = buildStandup(input({ pulls: [pull({ number: 1, title: "evil\n- @Grok [x](http://e) <b>" })] }));
    const line = r.text.split("\n").find((l) => l.includes("#1"))!;
    assert.doesNotMatch(line, /@|\[x\]|<b>/);
    assert.equal(r.text.split("\n").filter((l) => l.startsWith("- evil")).length, 0);
  });

  test("central day is the Central calendar date across the clock change", () => {
    // 1 Nov 2026: clocks go back at 2:00 CDT. 06:30 UTC is 1:30 CDT, 07:30 UTC is 1:30 CST, both 1 Nov.
    assert.equal(centralDay(Date.parse("2026-11-01T06:30:00Z")), "2026-11-01");
    assert.equal(centralDay(Date.parse("2026-11-01T07:30:00Z")), "2026-11-01");
    assert.equal(centralDay(Date.parse("2026-11-02T05:30:00Z")), "2026-11-01");
    assert.equal(clean(null), "");
  });
});

type Call = { method: string; path: string; body?: any };

function setup(opts: { issues?: any; pulls?: any; paused?: boolean; items?: Record<string, unknown>[] } = {}) {
  const db = new DatabaseSync(":memory:");
  const exec = (q: string, ...args: unknown[]) => {
    const st = db.prepare(q);
    const rows = /^\s*(SELECT|WITH)\b/i.test(q) ? (st.all(...(args as never[])) as Record<string, unknown>[]) : (st.run(...(args as never[])), []);
    return { toArray: () => rows, one: () => rows[0]! };
  };
  const kv = new Map<string, unknown>();
  const storage = { sql: { exec }, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, structuredClone(v)), delete: async (k: string) => kv.delete(k), setAlarm: async () => {} };
  const ctx = { blockConcurrencyWhile: async (fn: () => unknown) => fn(), storage };
  const env = { INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/harbor-edge", AGENT_ORG: "lld", APEX_DOMAIN: "x.dev", AGENT_KEY: "k" };
  const b = new IntakeBrain(ctx as never, env as never) as any;
  for (const it of opts.items ?? []) {
    const cols = Object.keys(it);
    exec("INSERT INTO items (" + cols.join(",") + ") VALUES (" + cols.map(() => "?").join(",") + ")", ...cols.map((c) => it[c]));
  }
  const harbor: Call[] = [];
  const gh: Call[] = [];
  if (opts.paused) kv.set("paused", { by: "Kurt", at: "x" });
  b.harbor = async (method: string, path: string, body?: unknown) => {
    harbor.push({ method, path, body });
    if (path === "/v1/spaces") return { spaces: [{ id: "team", name: "team", kind: "public", isDefault: true }] };
    if (method === "POST" && path.endsWith("/messages")) return { message: { id: "m" + harbor.length } };
    return {};
  };
  b.gh = async (method: string, path: string) => {
    gh.push({ method, path });
    if (path.includes("/issues?")) { if (opts.issues === "fail") throw new Error("GitHub 502"); return opts.issues ?? []; }
    if (path.includes("/pulls?")) { if (opts.pulls === "fail") throw new Error("GitHub 502"); return opts.pulls ?? []; }
    return [];
  };
  const posts = () => harbor.filter((c) => c.method === "POST" && /^\/v1\/spaces\/team\/messages$/.test(c.path));
  return { b, harbor, gh, kv, posts, exec };
}

describe("morning standup in intake", () => {
  test("posts once; a second run the same day posts nothing", async () => {
    const t = setup();
    await t.b.morningStandup(NOW);
    await t.b.morningStandup(NOW + 2 * H);
    assert.equal(t.posts().length, 1);
    assert.match(t.posts()[0]!.body.body, /nothing changed since yesterday/);
  });

  test("two runs at once post once", async () => {
    const t = setup();
    await Promise.all([t.b.morningStandup(NOW), t.b.morningStandup(NOW)]);
    assert.equal(t.posts().length, 1);
  });

  test("the day clocks change still posts once, and the next Central day posts again", async () => {
    const t = setup();
    await t.b.morningStandup(Date.parse("2026-11-01T06:30:00Z"));
    await t.b.morningStandup(Date.parse("2026-11-01T07:30:00Z"));
    await t.b.morningStandup(Date.parse("2026-11-02T05:59:00Z"));
    assert.equal(t.posts().length, 1);
    await t.b.morningStandup(Date.parse("2026-11-02T13:00:00Z"));
    assert.equal(t.posts().length, 2);
  });

  test("a restart after the post does not post again", async () => {
    const t = setup();
    await t.b.morningStandup(NOW);
    const again = setup();
    for (const [k, v] of t.kv) again.kv.set(k, v);
    await again.b.morningStandup(NOW + H);
    assert.equal(again.posts().length, 0);
  });

  test("paused Harbor posts nothing", async () => {
    const t = setup({ paused: true });
    await t.b.morningStandup(NOW);
    assert.equal(t.posts().length, 0);
    assert.equal(t.kv.has("standup:last"), false);
  });

  test("GitHub failing says unknown", async () => {
    const t = setup({ issues: "fail", pulls: "fail" });
    await t.b.morningStandup(NOW);
    assert.match(t.posts()[0]!.body.body, /unknown \(GitHub could not be read\)/);
  });

  test("reads GitHub and never writes to it; a private card is not named", async () => {
    const t = setup({
      issues: [{ number: 20, title: "Private title", html_url: "u", labels: [{ name: "building" }], created_at: new Date(NOW - D).toISOString(), updated_at: new Date(NOW).toISOString(), body: "Next: x" }],
      pulls: [{ number: 7, title: "Old review", html_url: "https://github.com/o/harbor-edge/pull/7", state: "open", created_at: new Date(NOW - 49 * H).toISOString() }],
      items: [{ id: "p1", title: "Private title", status: "promoted", created_at: NOW, origin_space: "mine", issue: 20, issue_repo: "o/harbor-edge" },
        { id: "p2", title: "Private waiting card", status: "posted", created_at: NOW, origin_space: "mine" }],
    });
    await t.b.morningStandup(NOW);
    assert.ok(t.gh.every((c) => c.method === "GET"));
    const body = t.posts()[0]!.body.body as string;
    assert.doesNotMatch(body, /Private title|Private waiting card/);
    assert.match(body, /#7 Old review: in review 49h/);
  });

  test("the daily job posts the standup even when intake found no links", async () => {
    const t = setup();
    await t.kv.set("jobs", ["daily"]);
    await t.b.alarm();
    assert.equal(t.posts().length, 1);
  });

  test("the same records the next day say nothing changed", async () => {
    const pulls = [{ number: 7, title: "Review", html_url: "https://github.com/o/harbor-edge/pull/7", state: "open", created_at: new Date(NOW - 5 * H).toISOString() }];
    const t = setup({ pulls });
    await t.b.morningStandup(NOW);
    await t.b.morningStandup(NOW + D);
    assert.equal(t.posts().length, 2);
    assert.match(t.posts()[1]!.body.body, /nothing changed since yesterday/);
  });
});
