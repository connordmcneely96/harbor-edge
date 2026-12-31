// A returned patch must not wait behind builds that already have their pull request: the hub issue stays open until the merge (30 Dec, a batch of twenty).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";

test("only a build still being made holds a slot; finished and waiting ones don't, whatever GitHub lists as open", async () => {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>(), acked: string[] = [];
  const sql = { exec: (q: string, ...a: unknown[]) => { const rows = db.prepare(q).all(...(a as never[])) as Record<string, unknown>[]; return { toArray: () => rows, one: () => rows[0]! }; } };
  const storage = { sql, list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => kv.delete(k), getAlarm: async () => null, setAlarm: async () => {} };
  const b = new (IntakeBrain as unknown as new (c: unknown, e: unknown) => Record<string, any>)({ storage, blockConcurrencyWhile: (f: () => Promise<unknown>) => f() }, { HUB_AGENT_KEY_CLAUDE: "k", AGENT_ORG: "o", AGENT_KEY: "a", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", APEX_DOMAIN: "x.test" });
  b.gh = async (m: string, p: string) => (m === "POST" ? { number: 9, html_url: "https://gh/9" } : /\/issues\/\d+$/.test(p) ? { state: "open" } : p.includes("/issues?") ? [{ number: 1 }, { number: 2 }, { number: 3 }] : []);
  b.alert = async () => [];
  b.harbor = async (m: string, p: string) => {
    if (p.endsWith("/ack")) acked.push(p);
    if (m === "GET" && p.endsWith("/invocations")) return { invocations: [{ id: "new", state: "pending", conversation: { spaceId: "s", threadRootId: "root" }, trigger: { messageId: "m", authorId: "u1", body: "[@Claude](#member:c) build this" } }] };
    if (p === "/v1/members") return { members: [{ id: "u1", displayName: "Connor" }] };
    if (p === "/v1/spaces") return { spaces: [{ id: "s", name: "team", kind: "shared" }] };
    return {};
  };
  const row = (id: string, state: string) => sql.exec("INSERT OR REPLACE INTO hub (id, repo, issue, issue_url, space_id, root_id, state, reported_at) VALUES (?, 'o/r', 1, 'https://gh/1', 's', 'root', ?, ?)", id, state, Date.now());
  row("a", "working"); row("b", "working");
  await b.hubSweepOnce();
  assert.equal(acked.length, 0, "two at work: the third waits");
  row("a", "done"); row("b", "waiting");
  await b.hubSweepOnce();
  assert.equal(acked.length, 1, "three issues are still open on GitHub, but nothing is at work");
});
