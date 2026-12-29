// 640B / 640U: IntakeBrain as Claude's connector, against fake Harbor and GitHub.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../../src/intake.ts";

type Call = { method: string; path: string; body?: any; key?: string };

function setup(opts: { invocations: any[]; pulls?: any[]; issue?: any; paused?: boolean; admins?: string; apiBilling?: string }) {
  const db = new DatabaseSync(":memory:");
  const exec = (q: string, ...args: unknown[]) => {
    const st = db.prepare(q);
    const rows = /^\s*(SELECT|WITH)\b/i.test(q) ? (st.all(...(args as never[])) as Record<string, unknown>[]) : (st.run(...(args as never[])), []);
    return { toArray: () => rows, one: () => rows[0]! };
  };
  const kv = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage = { sql: { exec }, list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => kv.delete(k), getAlarm: async () => alarm, setAlarm: async (t: number) => void (alarm = t) };
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage };
  const env = { INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/nexus", BUILD_REPOS: "o/harbor-edge", AGENT_ORG: "lld", APEX_DOMAIN: "x.dev", AGENT_KEY: "rbk_lld", HUB_AGENT_KEY_CLAUDE: "rbk_claude", HUB_CLAUDE_REPO: "o/harbor-edge", HARBOR_ADMINS: opts.admins ?? "", HUB_CLAUDE_API_BILLING: opts.apiBilling ?? "" };
  const b = new IntakeBrain(ctx as never, env as never) as any;
  const harbor: Call[] = [];
  const gh: Call[] = [];
  b.paused = async () => (opts.paused ? { by: "Kurt", at: 0 } : null);
  b.harbor = async (method: string, path: string, body?: unknown, key = env.AGENT_KEY) => {
    harbor.push({ method, path, body, key });
    if (path === "/v1/agent/invocations") return { invocations: opts.invocations };
    if (path === "/v1/members") return { members: [{ id: "u1", displayName: "Connor McNeely" }, { id: "u2", displayName: "Kurt" }] };
    return {};
  };
  b.gh = async (method: string, path: string, body?: unknown) => {
    gh.push({ method, path, body });
    if (method === "POST" && path.endsWith("/issues")) return { number: 41, html_url: "https://github.com/o/harbor-edge/issues/41" };
    if (path.includes("/issues?state=open")) return [];
    if (path.includes("/pulls?")) return opts.pulls ?? [];
    if (/\/issues\/\d+$/.test(path)) return opts.issue ?? { state: "open" };
    return {};
  };
  return { b, harbor, gh, kv, alarm: () => alarm, rows: () => exec("SELECT * FROM hub").toArray() };
}

const inv = (options: Record<string, string> = {}, authorId = "u1") => ({ id: "inv_1", state: "pending", conversation: { spaceId: "sp1", threadRootId: "m1" }, trigger: { messageId: "m2", authorId, body: "[@Claude](#member:a1) add a healthz route" }, options, updatedAt: "" });

describe("hub sweep (640B)", () => {
  test("a mention is acked, filed as a build issue on the subscription, and reported working with the link", async () => {
    const t = setup({ invocations: [inv()] });
    await t.b.hubSweep();
    assert.ok(t.harbor.filter((c) => c.path.startsWith("/v1/agent") || c.path.includes("/messages")).every((c) => c.key === "rbk_claude"));
    assert.deepEqual(t.harbor.find((c) => c.path === "/v1/agent/capabilities")!.body.options.map((o: any) => o.key), ["repo", "billing"]);
    assert.ok(t.harbor.some((c) => c.path === "/v1/agent/invocations/inv_1/ack"));
    const issue = t.gh.find((c) => c.method === "POST")!;
    assert.equal(issue.path, "/repos/o/harbor-edge/issues");
    assert.deepEqual(issue.body.labels, ["hub"]);
    assert.match(issue.body.body, /^@claude /);
    const said = t.harbor.find((c) => c.path === "/v1/spaces/sp1/messages")!;
    assert.match(said.body.body, /Runs on the subscription/);
    assert.deepEqual(t.harbor.find((c) => c.path === "/v1/agent/invocations/inv_1/update")!.body, { state: "working", activity: "Building", link: "https://github.com/o/harbor-edge/issues/41" });
    assert.equal(t.rows()[0]!.state, "working");
    assert.ok(t.alarm(), "a recheck is scheduled while the build is in flight");
    assert.deepEqual(t.kv.get("jobs"), ["hub"]);
  });

  test("the builder's PR finishes the invocation and says so in the thread", async () => {
    const t = setup({ invocations: [inv()] });
    await t.b.hubSweep();
    const t2 = { ...t };
    (t.b as any).gh = async (method: string, path: string) => (path.includes("/pulls?") ? [{ number: 9, html_url: "https://github.com/o/harbor-edge/pull/9", head: { ref: "claude/issue-41-20261216" } }] : { state: "open" });
    t.harbor.length = 0;
    await t.b.hubSweep();
    assert.match(t.harbor.find((c) => c.path === "/v1/spaces/sp1/messages")!.body.body, /pull\/9/);
    assert.deepEqual(t.harbor.find((c) => c.path === "/v1/agent/invocations/inv_1/update")!.body, { state: "done" });
    assert.equal(t2.rows()[0]!.state, "done");
  });

  test("paused: the mention stays pending (no ack, no issue) and is tried again later", async () => {
    const t = setup({ invocations: [inv()], paused: true });
    await t.b.hubSweep();
    assert.equal(t.harbor.some((c) => c.path.endsWith("/ack")), false);
    assert.equal(t.gh.some((c) => c.method === "POST"), false);
    assert.ok(t.alarm());
  });
});

describe("billing in the sweep (640U)", () => {
  test("API key picked by a non-admin runs on the subscription and says why", async () => {
    const t = setup({ invocations: [inv({ billing: "api_key" }, "u2")], admins: "Connor McNeely", apiBilling: "o/harbor-edge" });
    await t.b.hubSweep();
    assert.deepEqual(t.gh.find((c) => c.method === "POST")!.body.labels, ["hub"]);
    assert.match(t.harbor.find((c) => c.path === "/v1/spaces/sp1/messages")!.body.body, /Only an admin can pick API key/);
  });
  test("API key picked by an admin on a switched-on repo carries the billing label", async () => {
    const t = setup({ invocations: [inv({ billing: "api_key" })], admins: "Connor McNeely", apiBilling: "o/harbor-edge" });
    await t.b.hubSweep();
    assert.deepEqual(t.gh.find((c) => c.method === "POST")!.body.labels, ["hub", "billing:api-key"]);
    assert.match(t.harbor.find((c) => c.path === "/v1/spaces/sp1/messages")!.body.body, /Runs on the API key/);
  });
  test("no key, no hub: nothing is called", async () => {
    const t = setup({ invocations: [inv()] });
    t.b.env.HUB_AGENT_KEY_CLAUDE = undefined;
    await t.b.hubKick();
    assert.equal(t.harbor.length + t.gh.length, 0);
  });
});

describe("hub health (640B follow-up)", () => {
  test("a refused options declaration doesn't stop the mention being served, and status says so", async () => {
    const t = setup({ invocations: [inv()] });
    const base = t.b.harbor;
    t.b.harbor = async (method: string, path: string, body?: unknown, key?: string) => {
      if (path === "/v1/agent/capabilities") throw new Error("Harbor POST /v1/agent/capabilities → 400 bad");
      return base(method, path, body, key);
    };
    await t.b.hubSweep();
    assert.ok(t.gh.some((c) => c.method === "POST"), "the build was still filed");
    const line = await t.b.hubLine();
    assert.match(line, /ok: 1 waiting, 1 filed \(options not declared: .*400/);
    assert.match(line, /Builds in flight: 1/);
  });
  test("a failed pass is recorded for status and retried in a few minutes", async () => {
    const t = setup({ invocations: [] });
    t.b.harbor = async () => {
      throw new Error("Harbor GET /v1/agent/invocations → 401 unauthorized");
    };
    await t.b.hubSweep();
    assert.match(await t.b.hubLine(), /failed: .*401 unauthorized/);
    assert.ok(t.alarm(), "a retry is scheduled");
    assert.deepEqual(t.kv.get("jobs"), ["hub"]);
  });
  test("the key is trimmed before it goes in a header; status is honest before the first pass and when off", async () => {
    const t = setup({ invocations: [] });
    assert.equal(await t.b.hubLine(), "Claude hub: on, no check yet since the last deploy.");
    t.b.env.HUB_AGENT_KEY_CLAUDE = "rbk_claude\n";
    await t.b.hubSweep();
    assert.ok(t.harbor.every((c) => c.key === "rbk_claude"));
    t.b.env.HUB_AGENT_KEY_CLAUDE = undefined;
    assert.equal(await t.b.hubLine(), "Claude hub: off (no HUB_AGENT_KEY_CLAUDE secret).");
  });
});
