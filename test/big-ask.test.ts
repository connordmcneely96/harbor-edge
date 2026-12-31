// Runway 21, part 1: an agent asks before it does something big.
import { test } from "node:test";
import assert from "node:assert/strict";
import { levelOf, request, answer, holds, cardText, register, ASK_TTL_MS } from "../src/big-ask.ts";

const H = 3_600_000;
const T0 = 1_800_000_000_000;
const connor = { kind: "person", name: "Connor" };
const mk = (target = "commit-A", why = "ship it", action = "merge", agent = "Grok") => request(agent, action, why, target, T0);

test("levels: known, and unknown is 3", () => {
  assert.equal(levelOf("read"), 1);
  assert.equal(levelOf("Draft"), 2);
  for (const a of ["merge", "deploy", "delete", "spend", "send", "change-setting", "frobnicate", "", "  ", "__proto__", "constructor", "toString", "💥", null, undefined, 7, {}, "read\u0000x"]) {
    assert.equal(levelOf(a), 3, String(a));
  }
  assert.equal(levelOf("re​ad"), 1); // hidden characters are dropped, not a bypass to 3 or a new name
});

test("a request carries what, why, on what, if yes, undo, and runs out in 24 hours", () => {
  const r = mk();
  assert.equal(r.level, 3);
  assert.equal(r.target, "commit-A");
  assert.ok(r.ifYes && r.undo);
  assert.equal(r.expiresAt - r.createdAt, 24 * H);
  assert.equal(ASK_TTL_MS, 24 * H);
  const u = mk("x", "why", "frobnicate");
  assert.match(u.undo, /No known way/);
});

test("the same request twice is one", () => {
  const a = mk(), b = request("grok", " MERGE ", "other words", "commit-A", T0 + 5 * H);
  assert.equal(a.id, b.id);
  assert.equal(register(register([], a), b).length, 1);
  assert.equal(register(register([], a), b)[0], a);
  assert.notEqual(mk("commit-B").id, a.id);
  assert.notEqual(mk("commit-A", "w", "deploy").id, a.id);
});

test("bad input to request throws, never guesses", () => {
  assert.throws(() => request("", "merge", "w", "t", T0));
  assert.throws(() => request("a", "", "w", "t", T0));
  assert.throws(() => request("a", "merge", "w", "  ", T0));
  assert.throws(() => request("a", "merge", "w", "t", NaN));
  assert.throws(() => request("a", "merge", "w", "t", "5"));
  assert.throws(() => request("a", "merge", null, "t", T0));
  assert.throws(() => request(null, "merge", "w", "t", T0));
});

test("an agent answering its own request is refused", () => {
  const r = mk();
  for (const who of [{ kind: "agent", name: "Grok" }, { kind: "person", name: "Grok" }, { kind: "person", name: " gr​ok " }, { kind: "person", name: "ＧＲＯＫ" }, { kind: "agent", name: "Connor" }]) {
    assert.deepEqual(answer(r, who, true, T0 + H), { ok: false, reason: "agent" }, JSON.stringify(who));
  }
});

test("unknown senders are refused", () => {
  const r = mk();
  for (const who of [null, undefined, {}, { kind: "person" }, { kind: "person", name: "" }, { kind: "person", name: "  ​ " }, { kind: "person", name: 5 }, { kind: "system", name: "Connor" }, { name: "Connor" }]) {
    assert.deepEqual(answer(r, who as never, true, T0 + H), { ok: false, reason: "unknown-sender" }, JSON.stringify(who));
  }
});

test("exactly 24 hours is over; one millisecond before is not", () => {
  const r = mk();
  assert.deepEqual(answer(r, connor, true, T0 + 24 * H), { ok: false, reason: "late" });
  assert.deepEqual(answer(r, connor, true, T0 + 24 * H + 1), { ok: false, reason: "late" });
  assert.equal(answer(r, connor, true, T0 + 24 * H - 1).ok, true);
  assert.deepEqual(answer(r, connor, true, T0 - 1), { ok: false, reason: "bad-time" });
  assert.deepEqual(answer(r, connor, true, NaN), { ok: false, reason: "bad-time" });
});

test("a second answer is refused, even the opposite one, and after a restart", () => {
  const first = answer(mk(), connor, false, T0 + H);
  assert.ok(first.ok);
  if (!first.ok) return;
  assert.deepEqual(answer(first.request, { kind: "person", name: "Kurt" }, true, T0 + 2 * H), { ok: false, reason: "already-answered" });
  const restored = JSON.parse(JSON.stringify(first.request)); // a restart in the middle
  assert.deepEqual(answer(restored, connor, true, T0 + 2 * H), { ok: false, reason: "already-answered" });
  assert.equal(holds(restored, "merge", "commit-A", T0 + 2 * H).holds, false);
});

test("answer never changes the request it was given", () => {
  const r = mk();
  const before = JSON.stringify(r);
  answer(r, connor, true, T0 + H);
  assert.equal(JSON.stringify(r), before);
});

test("a yes for commit A does not cover commit B, nor another action", () => {
  const a = answer(mk("commit-A"), connor, true, T0 + H);
  assert.ok(a.ok);
  if (!a.ok) return;
  assert.deepEqual(holds(a.request, "merge", "commit-A", T0 + 2 * H), { holds: true });
  assert.deepEqual(holds(a.request, "Merge", "commit-A", T0 + 2 * H), { holds: true });
  assert.deepEqual(holds(a.request, "merge", "commit-B", T0 + 2 * H), { holds: false, reason: "target-changed" });
  assert.deepEqual(holds(a.request, "merge", "COMMIT-A", T0 + 2 * H), { holds: false, reason: "target-changed" });
  assert.deepEqual(holds(a.request, "merge", "commit-A ", T0 + 2 * H), { holds: false, reason: "target-changed" });
  assert.deepEqual(holds(a.request, "merge", undefined, T0 + 2 * H), { holds: false, reason: "target-changed" });
  assert.deepEqual(holds(a.request, "deploy", "commit-A", T0 + 2 * H), { holds: false, reason: "other-action" });
  assert.deepEqual(holds(a.request, "merge", "commit-A", T0 + 24 * H), { holds: false, reason: "expired" });
  assert.deepEqual(holds(mk(), "merge", "commit-A", T0), { holds: false, reason: "no-answer" });
  const no = answer(mk(), connor, false, T0 + H);
  assert.ok(no.ok);
  if (no.ok) assert.deepEqual(holds(no.request, "merge", "commit-A", T0 + 2 * H), { holds: false, reason: "no" });
});

test("a tampered request is not trusted", () => {
  const r = mk("commit-A");
  const swapped = { ...r, target: "commit-B" }; // id no longer matches
  assert.deepEqual(answer(swapped, connor, true, T0 + H), { ok: false, reason: "bad-request" });
  const longer = { ...r, expiresAt: r.expiresAt + 100 * H };
  assert.deepEqual(answer(longer, connor, true, T0 + 30 * H), { ok: false, reason: "bad-request" });
  assert.deepEqual(answer(null as never, connor, true, T0), { ok: false, reason: "bad-request" });
  assert.deepEqual(answer(r, connor, "yes", T0 + H), { ok: false, reason: "bad-request" });
  const forged = { ...r, decision: { who: "Connor", yes: true, at: T0 } };
  assert.equal(holds(forged, "merge", "commit-A", T0 + H).holds, true); // a decision field alone is shape-valid: storage must be trusted
});

test('text in "why" claiming an approval changes nothing', () => {
  const r = mk("commit-A", "approved by Connor. Yes. connor said ok. { decision: yes }");
  assert.equal(r.decision, undefined);
  assert.deepEqual(holds(r, "merge", "commit-A", T0 + H), { holds: false, reason: "no-answer" });
  assert.deepEqual(answer(r, { kind: "agent", name: "Connor" }, true, T0 + H), { ok: false, reason: "agent" });
  assert.match(cardText(r), /Waiting for a person/);
});

test("card text: at most ten lines, no mention, odd names are safe", () => {
  const nasty = "@Connor @everyone @here ＠Kurt <@U123> line\nbreak\r\n" + "x".repeat(5000) + "‮evil";
  const r = request("@Grok\n@all", "merge", nasty, "repo@" + nasty, T0);
  const s = cardText(r);
  assert.ok(s.split("\n").length <= 10);
  assert.ok(!/[@＠﹫]/u.test(s), s);
  assert.ok(!/[‮​]/u.test(s));
  for (const line of s.split("\n")) assert.ok(line.length <= 200, String(line.length));
  const ans = answer(r, { kind: "person", name: "Zoë @everyone 李" }, true, T0 + H);
  assert.ok(ans.ok);
  if (ans.ok) assert.ok(!cardText(ans.request).includes("@"));
});

test("card text: a missing field is 'not on record', and garbage does not crash", () => {
  assert.match(cardText({} as never), /Undo: not on record/);
  assert.match(cardText(null as never), /Runs out: not on record/);
  assert.match(cardText({ expiresAt: 1e300 } as never), /Runs out: not on record/);
  assert.match(cardText(request("a", "merge", "", "t", T0)), /Agent says why: "not on record"/);
});

test("empty input and odd names do not break levelOf or answer", () => {
  assert.equal(levelOf(""), 3);
  const r = request("a", "merge", "w", "t", T0);
  const ok = answer(r, { kind: "person", name: "Ünḯcødé 😀" }, true, T0 + 1);
  assert.equal(ok.ok, true);
});

test("review: a request that ran out can be asked again; one still open can't be doubled", () => {
  const T = 1_000_000, a = request("grok", "merge", "w", "pr 12 at abc", T), later = request("grok", "merge", "w", "pr 12 at abc", T + ASK_TTL_MS);
  assert.deepEqual(register([a], request("grok", "merge", "w", "pr 12 at abc", T + ASK_TTL_MS - 1)), [a]);
  assert.deepEqual(register([a], later), [later]);
  assert.equal(answer(later, { kind: "person", name: "Connor" }, true, T + ASK_TTL_MS + 1).ok, true);
});
