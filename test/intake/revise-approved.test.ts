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
      list: async () => new Map(), get: async () => undefined, put: async () => {}, delete: async () => {}, setAlarm: async () => {},
    },
  };
  globalThis.fetch = (async () => Response.json({})) as typeof fetch;
  const b = new IntakeBrain(ctx as never, { AGENT_ORG: "o", INTAKE_GH_REPO: "o/harbor-edge" } as never);
  const drafted: string[] = [];
  (b as unknown as { draftSpec: (id: string, notes: string) => Promise<void> }).draftSpec = async (id, notes) => { drafted.push(`${id}:${notes}`); };
  const add = (id: string, status: string, issue: number | null = null) => db.prepare("INSERT INTO items (id, title, status, root_id, issue, draft, created_at) VALUES (?,?,?,?,?,?,?)").run(id, `T ${id}`, status, `root-${id}`, issue, status === "posted" ? null : "{}", Date.now());
  const status = (id: string) => (db.prepare("SELECT status FROM items WHERE id = ?").get(id) as { status: string }).status;
  return { b, add, status, drafted };
}

describe("revise or skip an approved spec before it's filed (638W)", () => {
  test("revise sends it back for a person's approval with the notes", async () => {
    const { b, add, status, drafted } = brain();
    add("a", "approved");
    const reply = await b.reviseInThread("root-a", "vendor the SKILL.md files, no npm package", "Connor");
    assert.match(reply, /Re-draft/);
    assert.equal(status("a"), "spec");
    assert.deepEqual(drafted, ["a:vendor the SKILL.md files, no npm package (from Connor)"]);
  });
  test("a spec queued for a lane (6 Nov: 'no spec waiting') is revised too", async () => {
    const { b, add, status, drafted } = brain();
    add("q", "queued");
    assert.match(await b.reviseById(trackerId("q"), "vendor the skill folders", "Connor"), /Re-draft/);
    assert.equal(status("q"), "spec");
    assert.equal(drafted.length, 1);
    add("p", "posted");
    assert.match(await b.reviseById(trackerId("p"), "x y z", "Connor"), /no spec yet/, "a card that never had a spec says how to start one");
  });
  test("a filed spec (issue open) is not touched", async () => {
    const { b, add, status, drafted } = brain();
    add("f", "approved", 12);
    assert.match(await b.reviseInThread("root-f", "change it", "Connor"), /no spec waiting/);
    assert.match(await b.reviseById(trackerId("f"), "change it", "Connor"), /already filed as issue #12/);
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

import { repoCommand, instructionIntent, cardIntent } from "../../src/agent.ts";
import { trackerId } from "../../src/sprints.ts";
describe("skip and revise by tracker ID (638W)", () => {
  test("parsing: by ID, and thread-level revise doesn't swallow an ID", () => {
    assert.deepEqual(repoCommand("@LLD Agent skip H-7K2Q9F", "LLD Agent"), { kind: "skip", ids: ["H-7K2Q9F"] });
    assert.deepEqual(repoCommand("@LLD Agent revise H-7K2Q9F: vendor the skill, no adapter", "LLD Agent"), { kind: "revise", ids: ["H-7K2Q9F"], notes: "vendor the skill, no adapter" });
    // Connor's 6 Nov message, as Rowboat delivers it (code formatting, ", then").
    assert.deepEqual(repoCommand("@LLD Agent `skip H-4R9AT4`, then `H-ZB4CYM`", "LLD Agent"), { kind: "skip", ids: ["H-4R9AT4", "H-ZB4CYM"] });
    assert.deepEqual(repoCommand("@LLD Agent skip H-K7DX24 H-TG4B6M and H-ABCDEF", "LLD Agent"), { kind: "skip", ids: ["H-K7DX24", "H-TG4B6M", "H-ABCDEF"] });
    assert.deepEqual(repoCommand("@LLD Agent revise H-23CXAT and H-7D6VKE: vendor it", "LLD Agent"), { kind: "revise", ids: ["H-23CXAT", "H-7D6VKE"], notes: "vendor it" });
    assert.equal(repoCommand("@LLD Agent skip this one please", "LLD Agent"), null, "plain words are not IDs");
    // 6 Nov, second try: "revise A and B: …" was caught by the thread-level revise.
    const msg = "@LLD Agent revise H-23CXAT and H-7D6VKE: vendor the blank-page skill files, no adapter or package";
    assert.equal(instructionIntent(msg, "LLD Agent"), null);
    assert.equal(cardIntent(msg.replace("@LLD Agent ", "")), null);
    assert.deepEqual(repoCommand(msg, "LLD Agent"), { kind: "revise", ids: ["H-23CXAT", "H-7D6VKE"], notes: "vendor the blank-page skill files, no adapter or package" });
    assert.equal(instructionIntent("@LLD Agent revise H-7K2Q9F: vendor the skill", "LLD Agent"), null);
    assert.equal(cardIntent("revise H-7K2Q9F: vendor the skill"), null);
    assert.deepEqual(instructionIntent("@LLD Agent revise: make it smaller", "LLD Agent"), { kind: "revise", feedback: "make it smaller" });
  });
  test("skip by ID reaches an unfiled approved spec but not a filed one", async () => {
    const { b, add, status } = brain();
    add("x", "approved"); add("y", "promoted", 9);
    assert.match(await b.skipById(trackerId("x"), "Connor"), /Skipped/);
    assert.equal(status("x"), "skipped");
    assert.match(await b.skipById(trackerId("y"), "Connor"), /Close the issue on GitHub/);
    assert.equal(status("y"), "promoted");
  });
  test("revise by ID re-drafts an approved spec", async () => {
    const { b, add, status, drafted } = brain();
    add("r", "approved");
    assert.match(await b.reviseById(trackerId("r"), "vendor it", "Connor"), /Re-draft/);
    assert.equal(status("r"), "spec");
    assert.equal(drafted.length, 1);
  });
});

describe("revise reply (6 Nov: 'I don't see the new spec')", () => {
  test("links the card's own thread, and a sibling named twice is drafted once", async () => {
    const { b, add, drafted } = brain();
    add("base", "queued");
    const db = (b as unknown as { ctx: { storage: { sql: { exec: (q: string, ...a: unknown[]) => unknown } } } }).ctx.storage.sql;
    db.exec("UPDATE items SET space_id = 'S1' WHERE id = 'base'");
    db.exec("INSERT INTO items (id, title, status, root_id, space_id, sibling_of, draft, created_at) VALUES ('base|harbor-edge','T','queued','root-base','S1','base','{}',1)");
    const first = await b.reviseById(trackerId("base"), "vendor it", "Connor");
    assert.match(first, /Re-drafted 2 specs/);
    assert.match(first, /Open the new draft →\]\(https:\/\/o\.undefined\/o\/s\/S1\/t\/root-base\)/, "the Bridge's thread path, not /m/");
    assert.match(await b.reviseById(trackerId("base|harbor-edge"), "vendor it", "Connor"), /Already re-drafted/);
    assert.equal(drafted.length, 2);
  });
});

