// 638W: an approved spec still waiting for a lane can be corrected or skipped from its thread; a filed one can't.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../../src/intake.ts";

function brain() {
  const db = new DatabaseSync(":memory:");
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      get: async () => undefined, put: async () => {}, delete: async () => {}, setAlarm: async () => {},
    },
  };
  globalThis.fetch = (async () => Response.json({})) as typeof fetch;
  const b = new IntakeBrain(ctx as never, { AGENT_ORG: "o", INTAKE_GH_REPO: "o/harbor-edge" } as never);
  const drafted: string[] = [];
  (b as unknown as { draftSpec: (id: string, notes: string) => Promise<void> }).draftSpec = async (id, notes) => { drafted.push(`${id}:${notes}`); };
  const add = (id: string, status: string, issue: number | null = null) => db.prepare("INSERT INTO items (id, title, status, root_id, issue, created_at) VALUES (?,?,?,?,?,?)").run(id, `T ${id}`, status, `root-${id}`, issue, Date.now());
  const status = (id: string) => (db.prepare("SELECT status FROM items WHERE id = ?").get(id) as { status: string }).status;
  return { b, add, status, drafted };
}

describe("revise or skip an approved spec before it's filed (638W)", () => {
  test("revise sends it back for a person's approval with the notes", async () => {
    const { b, add, status, drafted } = brain();
    add("a", "approved");
    const reply = await b.reviseInThread("root-a", "vendor the SKILL.md files, no npm package", "Connor");
    assert.match(reply, /Re-drafting/);
    assert.equal(status("a"), "spec");
    assert.deepEqual(drafted, ["a:vendor the SKILL.md files, no npm package (from Connor)"]);
  });
  test("a filed spec (issue open) is not touched", async () => {
    const { b, add, status, drafted } = brain();
    add("f", "approved", 12);
    assert.match(await b.reviseInThread("root-f", "change it", "Connor"), /no spec waiting/);
    assert.equal(status("f"), "approved");
    assert.equal(drafted.length, 0);
  });
  test("skip reaches an unfiled approved spec; approve does not re-approve it", async () => {
    const { b, add, status } = brain();
    add("s", "approved");
    assert.match(await b.approveInThread("root-s", undefined, "Connor", true), /Skipped/);
    assert.equal(status("s"), "skipped");
    add("t", "approved");
    assert.match(await b.approveInThread("root-t", undefined, "Connor", false), /no waiting card/);
  });
});
