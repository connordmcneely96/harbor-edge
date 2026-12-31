import test from "node:test";
import assert from "node:assert/strict";
import { kindOf, notice, park, plan, replay, waitLeft, type Parked } from "../src/dead-letter.ts";

const caps = { maxTries: 5 }, P = (o: object = {}, n = 1000): Parked => { const p = park({ key: "k1", meant: "comment", to: "o/r#1", tries: 5, error: "x", ...o }, "tried 5 times", n); assert.ok(!("error" in p && !("key" in p))); return p as Parked; };
test("a refused key, a time-out and a busy answer get three different plans", () => {
  assert.equal(plan(1, { status: 401 }, 0, 0.5, caps).do, "park");
  assert.equal(plan(1, new Error("GitHub POST /x → 422 bad"), 0, 0.5, caps).do, "park");
  assert.equal(plan(1, new Error("timed out"), 0, 0.5, caps).do, "look first");
  assert.equal(plan(1, { status: 503 }, 0, 0.5, caps).do, "look first");
  assert.equal(plan(1, { status: 429 }, 0, 0.5, caps).do, "retry");
  assert.equal(kindOf({ status: 403, message: "secondary rate limit" }), "busy");
  assert.equal(kindOf({ status: 403, message: "not allowed" }), "refused for good");
});
test("waits grow to a cap, and the far side's own time wins", () => {
  const w = [1, 2, 3, 4].map((n) => plan(n, { status: 429 }, 0, 1, { maxTries: 9 })).map((p) => (p.do === "retry" ? p.waitMs : -1));
  assert.deepEqual(w, [30_000, 60_000, 120_000, 240_000]);
  const far = plan(60, { status: 429 }, 0, 1, { maxTries: 99, longestMs: 60_000 }); assert.ok(far.do === "retry" && far.waitMs === 60_000);
  const own = plan(1, { status: 429, retryAfterMs: 5000 }, 10, 0, caps); assert.ok(own.do === "retry" && own.at === 5010);
  assert.equal(plan(5, { status: 429 }, 0, 0.5, caps).do, "park");
  assert.equal(plan(1, { status: 429, retryAfterMs: 9e9 }, 0, 0.5, caps).do, "park");
  const bad = plan(1, { status: 429, retryAfterMs: -5 }, 0, NaN, caps); assert.ok(bad.do === "retry" && bad.waitMs > 0);
  for (const a of [0, NaN, "2", null]) assert.equal(plan(a, { status: 429 }, 0, 0.5, caps).do, "park");
});
test("a clock moved back never gives a negative or longer wait", () => {
  const p = { at: 1000, waitMs: 500 };
  assert.deepEqual([waitLeft(p, 2000), waitLeft(p, 700), waitLeft(p, -99999), waitLeft(p, NaN)], [0, 300, 500, 500]);
});
test("replaying twice sends once, with the same key, and looks first", () => {
  const a = replay(P()), b = replay(a.item);
  assert.deepEqual(a.send, { key: "k1", lookFirst: true });
  assert.equal(b.send, null);
  assert.ok("error" in park({ key: "", meant: "x", to: "y", tries: 1 }, "r", 1));
});
test("keys are taken out, 200 items give one message, and a failed notice makes no notice", () => {
  const p = P({ error: "Bearer ghp_" + "a1B2".repeat(9), meant: "" });
  assert.ok(!p.error.includes("a1B2a1B2")); assert.equal(p.meant, "not on record");
  const m = notice(Array.from({ length: 200 }, (_, i) => P({ key: `k${i}` })))!;
  assert.match(m, /^200 sends/); assert.ok(m.split("\n").length < 6);
  assert.equal(notice([P({ isNotice: true })]), null);
  assert.equal(notice([]), null);
  assert.match(notice("x")!, /could not be read/);
  assert.ok(!notice([P({ private: true, meant: "SECRET" })])!.includes("SECRET"));
});

// ── part 2: the store, the round, the commands ──
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedMs, deadLetterCommand, dropOne, ensureResends, keep, keepFailed, lateAlert, listSetAside, noticeTick, sendOne, tick, tryAgain, watchSend, type Deps, type Seen, type ResendSql } from "../src/dead-letter.ts";
import { notify } from "../src/notify.ts";

const wrap = (d: DatabaseSync): ResendSql => ({ exec: (q, ...b) => { const st = d.prepare(q); if (/^\s*SELECT|RETURNING/i.test(q)) return { toArray: () => st.all(...(b as never[])) as Record<string, unknown>[] }; st.run(...(b as never[])); return { toArray: () => [] }; } });
const mem = () => { const sql = wrap(new DatabaseSync(":memory:")); ensureResends(sql); return sql; };
const T0 = Date.parse("2026-12-31T12:00:00Z"), A = { level: "high" as const, title: "Build failed", body: "see it" };
const ENV = { NTFY_TOPIC: "t", NTFY_TOKEN: "x", TELEGRAM_BOT_TOKEN: "b", TELEGRAM_CHAT_ID: "c" };
const rows = (sql: ResendSql) => sql.exec("SELECT place, state, tries FROM resends ORDER BY id").toArray().map((r) => ({ ...r }));

test("429 on ntfy and a good Telegram gives one later ntfy and no second Telegram", async () => {
  const sql = mem(), calls: string[] = [], seen: Seen[] = [];
  const first = async (r: Request) => { calls.push(new URL(r.url).hostname); return new URL(r.url).hostname === "api.telegram.org" ? new Response("{}") : new Response("slow down", { status: 429, headers: { "retry-after": "20" } }); };
  const out = await notify(ENV, A, watchSend(seen, first));
  assert.deepEqual(out.map((x) => x.split(" ")[0]), ["ntfy", "Telegram"]);
  assert.equal(keepFailed(sql, "a1", A, seen, T0, 0.5).length, 1);
  assert.deepEqual(rows(sql), [{ place: "ntfy", state: "waiting", tries: 1 }]);
  const later: string[] = [], deps: Deps = { send: async (row, payload) => { later.push(row.place); await sendOne(ENV, row.place, JSON.parse(payload), async () => new Response("ok")); } };
  assert.deepEqual(await tick(sql, T0 + 19_000, 0.5, deps), { sent: 0, failed: 0 }); // it asked for 20 seconds
  assert.deepEqual(await tick(sql, T0 + 20_000, 0.5, deps), { sent: 1, failed: 0 });
  assert.deepEqual(await tick(sql, T0 + 9e6, 0.5, deps), { sent: 0, failed: 0 });
  assert.deepEqual(later, ["ntfy"]);
});
test("a restart in the middle sends once: a row left 'sending' is looked up, or not sent again and says so", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "dl-")), "do.sqlite"); let d = new DatabaseSync(file), sql = wrap(d); ensureResends(sql);
  keep(sql, { key: "k", place: "ntfy", kind: "alert", payload: JSON.stringify(A), meant: "alert", dest: "ntfy" }, { status: 429 }, T0, 0);
  let n = 0; const crash: Deps = { send: async () => { n++; d.close(); throw new Error("process died"); } };
  await tick(sql, T0 + 60_000, 0, crash).catch(() => null);
  d = new DatabaseSync(file); sql = wrap(d); ensureResends(sql); // restarted
  const ok: Deps = { send: async () => void n++ };
  await tick(sql, T0 + 61_000, 0, ok); assert.equal(n, 1); // too soon: another round may still be at it
  await tick(sql, T0 + 400_000, 0, ok); assert.equal(n, 1); // never a second copy
  assert.match(String(sql.exec("SELECT reason FROM resends").toArray()[0]!.reason), /not sent again/);
  assert.equal(rows(sql)[0]!.state, "parked");
  // with a look-up: found = done; can't tell = waits and does not send
  const s2 = mem(); keep(s2, { key: "k", place: "post", kind: "post", payload: "{}", meant: "m", dest: "d" }, { status: 429 }, T0, 0);
  s2.exec("UPDATE resends SET state = 'sending', look = 1 WHERE id = 1"); let sends = 0;
  await tick(s2, T0 + 400_000, 0, { send: async () => void sends++, look: async () => null });
  assert.equal(sends, 0); assert.equal(rows(s2)[0]!.state, "waiting");
  await tick(s2, T0 + 900_000, 0, { send: async () => void sends++, look: async () => true });
  assert.deepEqual([sends, rows(s2)[0]!.state], [0, "sent"]);
});
test("a clock moved back doesn't wait for ever, and the same key twice is one row", async () => {
  const sql = mem(); const it = { key: "k", place: "ntfy" as const, kind: "alert" as const, payload: JSON.stringify(A), meant: "alert", dest: "ntfy" };
  assert.equal(keep(sql, it, { status: 429 }, T0, 1), "kept"); assert.equal(keep(sql, it, { status: 429 }, T0, 1), "already kept");
  let n = 0; const deps: Deps = { send: async () => void n++ };
  const back = T0 - 10 * 86_400_000;
  await tick(sql, back, 0.5, deps); assert.equal(n, 0); // planned again from the earlier clock
  await tick(sql, back + 30_000, 0.5, deps); assert.equal(n, 1); // and due after its own wait, not ten days
});
test("after the last try it is set aside, listed without private words, tried again once and dropped", async () => {
  const sql = mem(); keep(sql, { key: "p", place: "ntfy", kind: "alert", payload: JSON.stringify(A), meant: 'alert "SECRETWORDS"', dest: "ntfy", private: true }, { status: 401 }, T0, 0);
  keep(sql, { key: "q", place: "Telegram", kind: "alert", payload: JSON.stringify(A), meant: 'alert "Build failed"', dest: "Telegram" }, { status: 400 }, T0, 0);
  const l = listSetAside(sql, T0 + 3_600_000, true); assert.ok(!l.includes("SECRETWORDS")); assert.match(l, /#2 · alert "Build failed"/); assert.match(listSetAside(sql, T0 + 3_600_000), /#2 · an alert → /); assert.ok(!listSetAside(sql, T0 + 3_600_000).includes("Build failed"));
  assert.match(tryAgain(sql, 2, T0), /will be sent again/); assert.match(tryAgain(sql, 2, T0), /already waiting/); assert.match(tryAgain(sql, 99, T0), /not on the set-aside list/);
  let n = 0; await tick(sql, T0 + 1, 0, { send: async () => void n++ }); assert.equal(n, 1);
  assert.match(dropOne(sql, 1, T0), /cleared/); assert.match(dropOne(sql, 1, T0), /already cleared/); assert.match(dropOne(sql, 7, T0), /not on/);
  assert.equal(listSetAside(sql, T0), "Nothing is set aside.");
  assert.match(listSetAside({ exec: () => { throw new Error("db"); } }, T0), /Could not read/);
  // five failures in a row end in the list
  const s3 = mem(); keep(s3, { key: "z", place: "ntfy", kind: "alert", payload: JSON.stringify(A), meant: "m", dest: "ntfy" }, { status: 429 }, T0, 0);
  for (let i = 1; i <= 6; i++) await tick(s3, T0 + i * 7 * 3_600_000, 0, { send: async () => { throw Object.assign(new Error("x"), { status: 429 }); } });
  assert.deepEqual(rows(s3), [{ place: "ntfy", state: "parked", tries: 5 }]);
});
test("200 failures give one notice, a failed notice gives none, and a clock moved back can't silence it for ever", async () => {
  const sql = mem(); for (let i = 0; i < 200; i++) keep(sql, { key: `k${i}`, place: "ntfy", kind: "alert", payload: "{}", meant: "m", dest: "ntfy" }, { status: 401 }, T0, 0);
  const told: string[] = [], send = async (t: string) => void told.push(t);
  assert.equal(await noticeTick(sql, T0, send), "sent"); assert.equal(await noticeTick(sql, T0 + 3_600_000, send), "not yet"); assert.equal(told.length, 1); assert.match(told[0]!, /^200 sends/);
  assert.equal(await noticeTick(sql, T0 + 2 * 86_400_000, send), "none"); // nothing new
  const s2 = mem(); keep(s2, { key: "n", place: "ntfy", kind: "alert", payload: "{}", meant: "notice", dest: "ntfy", isNotice: true }, { status: 401 }, T0, 0);
  assert.equal(await noticeTick(s2, T0, send), "none"); assert.equal(told.length, 1);
  keep(s2, { key: "x", place: "ntfy", kind: "alert", payload: "{}", meant: "m", dest: "ntfy" }, { status: 401 }, T0, 0);
  assert.equal(await noticeTick(s2, T0, send), "sent"); assert.match(told[1]!, /1 earlier notice/);
  keep(s2, { key: "y", place: "ntfy", kind: "alert", payload: "{}", meant: "m", dest: "ntfy" }, { status: 401 }, T0 - 5 * 86_400_000, 0);
  assert.equal(await noticeTick(s2, T0 - 5 * 86_400_000, send), "sent"); // clock five days back
});
test("an alert older than six hours says its time; a clock moved back is not old", () => {
  assert.equal(lateAlert(A, T0, T0 + 6 * 3_600_000), A); assert.equal(lateAlert(A, T0, T0 - 1e9), A); assert.equal(lateAlert(A, NaN, T0), A);
  const l = lateAlert(A, T0, T0 + 6 * 3_600_000 + 1); assert.match(l.title, /\(from 31 Dec 12:00 UTC\)/); assert.match(l.body, /sent late/);
});
test("commands: odd words, ids and a card's tracker ID", () => {
  assert.deepEqual(deadLetterCommand("[@LLD Agent](#member:x) set aside"), { op: "list" });
  assert.deepEqual(deadLetterCommand("@LLD Agent drop 12", "LLD Agent"), { op: "drop", id: 12 });
  assert.deepEqual(deadLetterCommand("try again #7."), { op: "again", id: 7 });
  for (const b of ["drop 123456", "drop H-4R9AT4", "drop 1; DROP TABLE x", "try again", "", "drop ´ñ🙂", "set aside all", "drop 12 13"]) assert.equal(deadLetterCommand(b), null, b);
});
test("the far side's time, a Telegram time and a bad header", async () => {
  assert.equal(askedMs("5"), 5000); assert.equal(askedMs("-5"), undefined); assert.equal(askedMs("soon"), undefined); assert.equal(askedMs(""), undefined);
  assert.equal(askedMs(new Date(T0 + 9000).toUTCString(), T0), 9000);
  const seen: Seen[] = []; await watchSend(seen, async () => new Response(JSON.stringify({ parameters: { retry_after: 3 } }), { status: 429 }))(new Request("https://api.telegram.org/botX/sendMessage"));
  assert.deepEqual(seen, [{ place: "Telegram", status: 429, retryAfterMs: 3000 }]);
  await assert.rejects(sendOne({}, "ntfy", A), /not set up/);
  await assert.rejects(watchSend([], async () => { throw new Error("net"); })(new Request("https://ntfy.sh/x")), /net/);
});
test("a throw or a dead table in the new part never stops the alert beside it", async () => {
  const seen: Seen[] = [{ place: "ntfy", status: 429 }];
  assert.throws(() => keepFailed({ exec: () => { throw new Error("no table"); } }, "i", A, seen, T0, 0), /no table/); // the caller (IntakeBrain.keepFailed) catches this
  assert.equal(keep(mem(), { key: " ", place: "ntfy", kind: "alert", payload: "{}", meant: "", dest: "" }, {}, T0, 0).hasOwnProperty("error"), true);
});

test("review: an alert that reached the phone another way is listed, but brings no notice", async () => {
  const sql = mem(), said: string[] = [], no = [{ place: "ntfy", status: 400 }];
  keepFailed(sql, "x", A, [...no, { place: "Telegram", status: 200 }], T0, 0.5);
  assert.equal(await noticeTick(sql, T0, async (t) => void said.push(t)), "none"); assert.match(listSetAside(sql, T0), /#1/);
  keepFailed(sql, "y", A, [...no, { place: "Telegram", status: 500 }], T0, 0.5);
  assert.equal(await noticeTick(sql, T0, async (t) => void said.push(t)), "sent"); assert.equal(said.length, 1);
});
