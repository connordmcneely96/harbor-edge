// A change to a kept page keeps a receipt and a way back (runway 194, part 2).
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { KEEP_MS, MAX_BEFORE_BYTES, canKeep, ensureDocReceipts, listReceipts, receiptsCommand, recordChange, sha256, undo, type DocSql, type UndoCtx } from "../src/doc-receipt.ts";

function mem(): { sql: DocSql; db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  const sql: DocSql = { exec: (q, ...a) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q) || /RETURNING/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] }; const r = st.run(...(a as never[])); return { toArray: () => [], rowsWritten: Number(r.changes) }; } };
  ensureDocReceipts(sql);
  return { sql, db };
}
const T0 = 1_800_000_000_000;
/** A page held in memory, with the read and write undo needs. */
function pages(init: Record<string, string>, fail: { read?: boolean; write?: boolean } = {}): { files: Record<string, string>; io: Pick<UndoCtx, "read" | "write"> } {
  const files = { ...init };
  return { files, io: {
    read: async (p) => { if (fail.read) throw new Error("boom"); return p in files ? files[p]! : null; },
    write: async (p, t) => { if (fail.write) throw new Error("boom"); files[p] = t; },
  } };
}
const ctx = (io: Pick<UndoCtx, "read" | "write">, o: Partial<UndoCtx> = {}): UndoCtx => ({ who: "Connor", person: true, spaceId: "s1", now: T0 + 1000, ...io, ...o });
const change = (o: Record<string, unknown> = {}) => ({ page: "o/r:notes/a.md", spaceId: null, private: false, by: "Harbor", approvedBy: "Connor", before: "old", after: "new", ...o }) as Parameters<typeof recordChange>[1];

test("sha256 matches the known value, also for non-ASCII text", async () => {
  assert.equal(await sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.notEqual(await sha256("é"), await sha256("e"));
});

test("undo puts the old text back, makes its own receipt, and a second undo is refused plainly", async () => {
  const { sql } = mem(), { files, io } = pages({ "o/r:notes/a.md": "new" });
  const r = await recordChange(sql, change(), T0); assert.ok(r.ok);
  const out = await undo(sql, 1, ctx(io)); assert.match(out, /Put .* back/);
  assert.equal(files["o/r:notes/a.md"], "old");
  assert.match(listReceipts(sql, "s1", T0 + 2000), /#2 .*undo of #1/s);
  files["o/r:notes/a.md"] = "new"; // the page is "new" again: the second undo still must not run
  const again = await undo(sql, 1, ctx(io)); assert.match(again, /already undone/); assert.equal(files["o/r:notes/a.md"], "new");
});

test("undo after someone else's edit is refused and nothing changes", async () => {
  const { sql } = mem(), { files, io } = pages({ "o/r:notes/a.md": "new" });
  await recordChange(sql, change(), T0);
  files["o/r:notes/a.md"] = "new, and then a person typed more";
  assert.match(await undo(sql, 1, ctx(io)), /changed again.*nothing was changed/);
  assert.equal(files["o/r:notes/a.md"], "new, and then a person typed more");
  assert.equal(sql.exec("SELECT undone_by FROM doc_receipts WHERE id = 1").toArray()[0]!.undone_by, null);
  assert.equal(sql.exec("SELECT COUNT(*) n FROM doc_receipts").toArray()[0]!.n, 1);
});

test("only a person can undo; an agent changes nothing", async () => {
  const { sql } = mem(), { files, io } = pages({ "o/r:notes/a.md": "new" });
  await recordChange(sql, change(), T0);
  assert.match(await undo(sql, 1, ctx(io, { person: false })), /Only a person/);
  assert.equal(files["o/r:notes/a.md"], "new");
});

test("not on record, could not read and nothing found are three answers", async () => {
  const { sql } = mem();
  await recordChange(sql, change(), T0);
  assert.match(await undo(sql, 99, ctx(pages({}).io)), /not on record/);
  assert.match(await undo(sql, 1, ctx(pages({}, { read: true }).io)), /Could not read/);
  assert.match(await undo(sql, 1, ctx(pages({}).io)), /Nothing found/);
  assert.match(await undo(sql, null, ctx(pages({}).io)), /Say which one/);
  for (const bad of [0, -1, 1.5, NaN]) assert.match(await undo(sql, bad, ctx(pages({}).io)), /Say which one/);
  const broken: DocSql = { exec: () => { throw new Error("db"); } };
  assert.match(await undo(broken, 1, ctx(pages({}).io)), /Could not read the receipts/);
  assert.match(listReceipts(broken, "s1", T0), /Could not read the receipts.*not the same as none/);
  assert.match(listReceipts(mem().sql, "s1", T0), /No receipts on record/);
});

test("a private page's receipt is told only in its own Space", async () => {
  const { sql } = mem(), { files, io } = pages({ "o/r:secret.md": "new" });
  await recordChange(sql, change({ page: "o/r:secret.md", private: true, spaceId: "mine" }), T0);
  assert.doesNotMatch(listReceipts(sql, "other", T0 + 5), /secret/);
  assert.match(listReceipts(sql, "other", T0 + 5), /No receipts on record/);
  assert.doesNotMatch(listReceipts(sql, "", T0 + 5), /secret/);
  assert.match(listReceipts(sql, "mine", T0 + 5), /secret\.md/);
  assert.match(await undo(sql, 1, ctx(io, { spaceId: "other" })), /not on record/);
  assert.equal(files["o/r:secret.md"], "new");
  assert.match(await undo(sql, 1, ctx(io, { spaceId: "mine" })), /Put/);
});

test("a failed receipt means no change: too big, no clock, bad input and a broken table", async () => {
  const { sql } = mem(), big = "x".repeat(MAX_BEFORE_BYTES + 1);
  const r = await recordChange(sql, change({ before: big }), T0); assert.ok(!r.ok && /Nothing was changed/.test(r.reason) && /KB/.test(r.reason));
  assert.equal(canKeep("x".repeat(MAX_BEFORE_BYTES)).ok, true);
  assert.equal(canKeep("é".repeat(MAX_BEFORE_BYTES / 2 + 1)).ok, false); // bytes, not characters
  assert.equal((await recordChange(sql, change(), NaN)).ok, false);
  assert.equal((await recordChange(sql, change({ page: "  " }), T0)).ok, false);
  assert.equal((await recordChange({ exec: () => { throw new Error("db"); } }, change(), T0)).ok, false);
  assert.equal(sql.exec("SELECT COUNT(*) n FROM doc_receipts").toArray()[0]!.n, 0);
});

test("a receipt is kept 30 days to the millisecond, and an empty page can still be put back", async () => {
  const { sql } = mem(), { files, io } = pages({ "o/r:notes/a.md": "new" });
  await recordChange(sql, change({ before: "" }), T0);
  assert.match(listReceipts(sql, "s", T0 + KEEP_MS - 1), /#1/);
  assert.match(listReceipts(sql, "s", T0 + KEEP_MS), /No receipts/);
  assert.match(await undo(sql, 1, ctx(io, { now: T0 + KEEP_MS })), /not on record/);
  assert.match(await undo(sql, 1, ctx(io, { now: T0 + KEEP_MS - 1 })), /Put/);
  assert.equal(files["o/r:notes/a.md"], "");
  await recordChange(sql, change(), T0 + KEEP_MS); // an old one is cleared as a new one is kept
  assert.equal(sql.exec("SELECT COUNT(*) n FROM doc_receipts WHERE id = 1").toArray().length ? Number(sql.exec("SELECT COUNT(*) n FROM doc_receipts WHERE id = 1").toArray()[0]!.n) : -1, 0);
});

test("a page that was new has nothing to put back, and says so", async () => {
  const { sql } = mem(), { io } = pages({ "o/r:notes/a.md": "new" });
  await recordChange(sql, change({ before: null }), T0);
  assert.match(await undo(sql, 1, ctx(io)), /new page.*Nothing was changed/);
  assert.match(listReceipts(sql, "s", T0 + 5), /new page, nothing to put back/);
});

test("two undos at once change the page once", async () => {
  const { sql } = mem(), { files, io } = pages({ "o/r:notes/a.md": "new" });
  await recordChange(sql, change(), T0);
  const [a, b] = await Promise.all([undo(sql, 1, ctx(io)), undo(sql, 1, ctx(io))]);
  assert.equal([a, b].filter((x) => /^Put /.test(x)).length, 1);
  assert.equal(sql.exec("SELECT COUNT(*) n FROM doc_receipts").toArray()[0]!.n, 2);
  assert.equal(files["o/r:notes/a.md"], "old");
});

test("a write that fails leaves the receipt unmarked and no undo receipt behind", async () => {
  const { sql } = mem(), { files, io } = pages({ "o/r:notes/a.md": "new" }, { write: true });
  await recordChange(sql, change(), T0);
  assert.match(await undo(sql, 1, ctx(io)), /may or may not/);
  assert.equal(sql.exec("SELECT COUNT(*) n FROM doc_receipts").toArray()[0]!.n, 1);
  assert.equal(sql.exec("SELECT undone_by FROM doc_receipts").toArray()[0]!.undone_by, null);
  assert.equal(files["o/r:notes/a.md"], "new");
});

test("odd page names and names cannot ping anyone or break the list", async () => {
  const { sql } = mem();
  await recordChange(sql, change({ page: "o/r:a`b\n@all `x`.md", by: "@everyone\nnow" }), T0);
  const out = listReceipts(sql, "s", T0 + 5);
  assert.doesNotMatch(out, /@(?!​)/); assert.equal(out.split("\n").length, 2);
});

test("only the last ten show, newest first", async () => {
  const { sql } = mem();
  for (let i = 0; i < 12; i++) await recordChange(sql, change({ page: `o/r:p${i}.md` }), T0 + i);
  const lines = listReceipts(sql, "s", T0 + 100).split("\n").slice(1);
  assert.equal(lines.length, 10); assert.match(lines[0]!, /^#12 /); assert.match(lines[9]!, /^#3 /);
});

test("the command is only the command", () => {
  assert.deepEqual(receiptsCommand("@LLD Agent receipts", "LLD Agent"), { op: "list" });
  assert.deepEqual(receiptsCommand("@LLD Agent undo 7.", "LLD Agent"), { op: "undo", id: 7 });
  assert.deepEqual(receiptsCommand("@LLD Agent undo", "LLD Agent"), { op: "undo", id: null });
  for (const t of ["", "receipts please", "undo 7 and delete it", "undo abc", "@LLD Agent undo 1234567890"]) assert.equal(receiptsCommand(t, "LLD Agent"), null);
});

// ── inside Harbor: the change itself, with a fake GitHub ────────────────────────────────────────────────────────────
function brain(sqlBroken = false) {
  const { db } = mem(); const kv = new Map<string, unknown>(), files = new Map<string, string>([["knowledge/sources/n.md", "---\nstatus: carded\n---\nbody\n"]]);
  const exec = (q: string, ...a: unknown[]) => { if (sqlBroken && /doc_receipts/.test(q)) throw new Error("db"); const st = db.prepare(q); if (/^\s*SELECT/i.test(q) || /RETURNING/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; const r = st.run(...(a as never[])); return { toArray: () => [], rowsWritten: Number(r.changes) }; };
  const c = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec }, list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {} } };
  const puts: string[] = []; let putFails = false;
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname.replace(/^\/repos\/[^/]+\/[^/]+\/contents\//, "");
    if (init.method === "PUT") { if (putFails) return new Response("no", { status: 500 }); const body = JSON.parse(String(init.body)); files.set(path, Buffer.from(body.content, "base64").toString("utf8")); puts.push(path); return new Response("{}", { status: 200 }); }
    return files.has(path) ? new Response(JSON.stringify({ content: Buffer.from(files.get(path)!).toString("base64"), sha: "s" }), { status: 200 }) : new Response("nf", { status: 404 });
  }) as typeof fetch;
  const b = new IntakeBrain(c as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "x.example.com", INTAKE_GH_TOKEN: "t", KNOWLEDGE_GH_REPO: "o/know" } as never) as unknown as { putFile(r: string, p: string, u: (p: string | null) => string, m: string, rc?: { by: string; approvedBy: string }): Promise<void>; docReceipts(c: unknown, person: boolean, who: string, space: string): Promise<string> };
  return { b, files, puts, db, failPuts: (v: boolean) => { putFails = v; } };
}

test("inside Harbor: a changed page gets a receipt, then undo puts it back; an edit in between refuses it", async () => {
  const w = brain(); const p = "knowledge/sources/n.md";
  await w.b.putFile("o/know", p, (x) => x!.replace("carded", "posted"), "m", { by: "Harbor", approvedBy: "Connor" });
  assert.match(w.files.get(p)!, /posted/);
  assert.match(await w.b.docReceipts({ op: "list" }, true, "Connor", "s"), /#1 .*knowledge\/sources\/n\.md.*approved by Connor/);
  w.files.set(p, w.files.get(p)! + "typed by a person\n");
  assert.match(await w.b.docReceipts({ op: "undo", id: 1 }, true, "Connor", "s"), /changed again/);
  w.files.set(p, w.files.get(p)!.replace("typed by a person\n", ""));
  assert.match(await w.b.docReceipts({ op: "undo", id: 1 }, true, "Connor", "s"), /Put/);
  assert.match(w.files.get(p)!, /carded/);
});

test("inside Harbor: no receipt, no change; a failed write drops its receipt", async () => {
  const bad = brain(true), p = "knowledge/sources/n.md", before = bad.files.get(p);
  await assert.rejects(bad.b.putFile("o/know", p, (x) => x + "more", "m", { by: "Harbor", approvedBy: "" }), /receipt could not be kept/);
  assert.equal(bad.files.get(p), before); assert.equal(bad.puts.length, 0);
  const ok = brain(); ok.failPuts(true);
  await assert.rejects(ok.b.putFile("o/know", p, (x) => x + "more", "m", { by: "Harbor", approvedBy: "" }));
  assert.equal(ok.db.prepare("SELECT COUNT(*) n FROM doc_receipts").get()!.n, 0);
  // a page with no receipt asked for is changed as before
  const plainW = brain(true); await plainW.b.putFile("o/know", p, (x) => x + "more", "m"); assert.match(plainW.files.get(p)!, /more$/);
});

test("a page over 100 KB is refused before the change, saying so", async () => {
  const w = brain(), p = "knowledge/sources/n.md"; w.files.set(p, "y".repeat(MAX_BEFORE_BYTES + 5));
  await assert.rejects(w.b.putFile("o/know", p, (x) => x + "z", "m", { by: "Harbor", approvedBy: "" }), /KB.*Nothing was changed/);
  assert.equal(w.puts.length, 0);
});
