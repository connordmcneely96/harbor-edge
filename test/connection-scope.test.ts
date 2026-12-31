import test from "node:test";
import assert from "node:assert/strict";
import {
  newConnection,
  maySee,
  renew,
  cut,
  listText,
} from "../src/connection-scope.ts";

test("nothing picked means nothing seen, never everything", () => {
  const conn = newConnection("person-1", "MyApp", [], 1000);
  const res = maySee(conn, { id: "space-1", visibility: "open", memberIds: ["person-1"] }, "read", 1500);
  assert.equal(res.allowed, false);
  assert.equal(res.reason, "no_spaces_picked");
});

test("leaving a Space ends sight of it on the next question", () => {
  const conn = newConnection("person-1", "MyApp", ["space-1"], 1000);
  assert.equal(
    maySee(conn, { id: "space-1", memberIds: ["person-1"] }, "read", 2000).allowed,
    true,
  );
  const afterLeaving = maySee(conn, { id: "space-1", memberIds: ["person-2"] }, "read", 2001);
  assert.equal(afterLeaving.allowed, false);
  assert.equal(afterLeaving.reason, "person_left_space");
});

test("a new Space is not seen by an old connection", () => {
  const conn = newConnection("person-1", "MyApp", ["space-1"], 1000);
  const res = maySee(conn, { id: "space-new", visibility: "private", memberIds: ["person-1"] }, "read", 2000);
  assert.equal(res.allowed, false);
  assert.equal(res.reason, "private_space_not_picked");
});

test("one second past the end is denied", () => {
  const conn = newConnection("person-1", "MyApp", { spaceIds: ["space-1"], ttlMs: 10_000 }, 1000);
  assert.equal(maySee(conn, { id: "space-1" }, "read", 10_999).allowed, true);
  assert.equal(maySee(conn, { id: "space-1" }, "read", 11_000).reason, "expired"); // the exact end is over (part 2 fix: was still allowed)
  const late = maySee(conn, { id: "space-1" }, "read", 12_000);
  assert.equal(late.allowed, false);
  assert.equal(late.reason, "expired");
});

test("a renamed Space keeps its rule because matching uses ID", () => {
  const conn = newConnection("person-1", "MyApp", ["space-abc"], 1000);
  const renamed = maySee(conn, { id: "space-abc", name: "Brand New Name", memberIds: ["person-1"] }, "read", 2000);
  assert.equal(renamed.allowed, true);
});

test("renew only keeps what is still allowed and never grows", () => {
  const conn = newConnection("person-1", "MyApp", { spaceIds: ["s1", "s2"], actions: ["read"] }, 1000);
  const renewed = renew(conn, 5000, {
    stillAllowedSpaceIds: ["s1", "s3"],
    stillAllowedActions: ["read", "write"],
  });
  assert.equal(renewed.ok, true);
  assert.deepEqual(renewed.connection.spaceIds, ["s1"]);
  assert.deepEqual(renewed.connection.actions, ["read"]);
});

test("cut stops access at once and stays cut on renew", () => {
  const conn = newConnection("person-1", "MyApp", ["s1"], 1000);
  const stopped = cut(conn, 2000);
  assert.equal(maySee(stopped, { id: "s1" }, "read", 2001).allowed, false);
  const retry = renew(stopped, 3000);
  assert.equal(retry.ok, false);
  assert.equal(retry.reason, "connection_cut");
});

test("two connections to the same app have distinct names", () => {
  const a = newConnection("p1", "Notes", ["s1"], 1000);
  const b = newConnection("p1", "Notes", ["s2"], 1000);
  assert.notEqual(a.name, b.name);
  assert.notEqual(a.id, b.id);
});

test("listText distinguishes never used from not on record", () => {
  const a = newConnection("p1", "AppA", ["s1"], 1000, { lastUsedStatus: "never_used" });
  const b = newConnection("p1", "AppB", ["s1"], 1000, { lastUsedStatus: "not_on_record" });
  const text = listText([a, b]);
  assert.ok(text.includes("never used"));
  assert.ok(text.includes("not on record"));
});

test("review: renewing never makes a connection longer, and what isn't known is a no", async () => {
  const { listText, maySee, newConnection, renew } = await import("../src/connection-scope.ts");
  let c = newConnection("p", "app", { spaceIds: ["s"], ttlMs: 1000 }, 0);
  for (const at of [900, 1800, 2700]) { const r = renew(c, at, { stillAllowedSpaceIds: ["s"], ttlMs: 9e9 }); assert.equal(r.ok, true); c = r.connection; assert.equal(c.expiresAt, at + 1000); }
  assert.equal(renew(c, 3701, { stillAllowedSpaceIds: ["s"] }).reason, "ended_ask_a_person");
  assert.equal(renew(c, 3000).reason, "allowed_spaces_not_known");
  assert.equal(maySee({ ...c, expiresAt: NaN }, { id: "s" }, "read", 3000).allowed, false);
  assert.equal(maySee(c, { id: "s", visibility: "private" }, "read", 3000).reason, "members_not_known");
  assert.equal(maySee(c, { id: "s", visibility: "private", memberIds: ["p"] }, "read", 3000).allowed, true);
  assert.notEqual(newConnection("p", "app", ["s"], 1).id, newConnection("p", "app", ["s"], 2).id);
  assert.match(listText([c], 9999), /ends: ended/);
});

// ---------- runway 162, part 2 ----------
import { UNTIL_CUT_MS, connectionsText, cutServer, findSpace, openConnection, parseScopeCommand, readScope, scopeKey, scopeRefusal, spaceRefs } from "../src/connection-scope.ts";

/** In-memory storage. Reads yield, like real storage; transactions run one at a time. */
function fakeStore(opts: { serial?: boolean } = {}) {
  const m = new Map<string, unknown>(); let chain: Promise<unknown> = Promise.resolve();
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const t = { get: async (k: string) => { await tick(); return structuredClone(m.get(k)); }, put: async (k: string, v: unknown) => { await tick(); m.set(k, structuredClone(v)); } };
  return { m, ...t, async transaction<T>(fn: (x: typeof t) => Promise<T>): Promise<T> {
    if (opts.serial === false) return fn(t); // a store with no lock: used to show the test can fail
    const run = chain.then(() => fn(t)); chain = run.catch(() => {}); return run;
  } };
}
const ROWS = [{ id: "s-open", name: "General", kind: "channel" }, { id: "s-priv", name: "Connor's Space", kind: "channel", members: ["admin"] }, { id: "s-dm", name: "dm", kind: "direct", members: ["admin"] }];
const SP = spaceRefs(ROWS, ["connors-space"])!;
const ADMIN = { id: "admin", admin: true, agent: false };
const NOW = 1_800_000_000_000, DAY = 86_400_000;
const let_ = (server: string, space: string, ttl: string) => parseScopeCommand(`let ${server} ${ttl.startsWith("c") ? "change" : "read"} ${space} ${ttl.slice(ttl.indexOf(" ") + 1)}`, [server])!;

test("162/2 the words: open, cut, list; ordinary talk is left alone", () => {
  const names = ["grokbot", "My Tool"];
  assert.deepEqual(parseScopeCommand("let grokbot read General for 7 days", names), { kind: "let", server: "grokbot", space: "General", action: "read", ttlMs: 7 * DAY, untilCut: false });
  assert.deepEqual(parseScopeCommand("Let GrokBot change \"Connor's Space\" until I cut it.", names), { kind: "let", server: "grokbot", space: "Connor's Space", action: "write", ttlMs: UNTIL_CUT_MS, untilCut: true });
  assert.equal((parseScopeCommand("let my tool read #general for 1 week", names) as { space: string }).space, "general");
  assert.deepEqual(parseScopeCommand("cut grokbot", names), { kind: "cut", server: "grokbot" });
  assert.deepEqual(parseScopeCommand("connections!", names), { kind: "list" });
  for (const bad of ["", "cut the intro", "cut", "let grokbot read General", "let grokbot read General for 0 days", "let grokbot read General for 99999 days", "let grokbot read  for 3 days", "let other read General for 3 days", "let grokbot read General for 3 fortnights", "cut grokbot and more"]) {
    const r = parseScopeCommand(bad, names);
    assert.ok(r === null || r.kind === "usage", bad); // never an open
  }
  assert.equal(parseScopeCommand(undefined as unknown as string, names), null);
});

test("162/2 a tool approved for everyone is still refused in a private Space or a direct message", async () => {
  const st = fakeStore();
  assert.equal(await scopeRefusal(st, "grokbot", SP, "s-open", "read", NOW), null); // no entry: shared works as today
  for (const id of ["s-priv", "s-dm"]) assert.match((await scopeRefusal(st, "grokbot", SP, id, "read", NOW))!, /grokbot.*(Connor's Space|dm)/);
  assert.match((await scopeRefusal(st, "grokbot", SP, "nope", "read", NOW))!, /could not tell which Space/);
  assert.match((await scopeRefusal(st, "grokbot", null, "s-open", "read", NOW))!, /could not tell which Space/);
  assert.match(await connectionsText(st, ["grokbot"], NOW, false), /no entry.*private Space or direct message is refused/);
});

test("162/2 only an admin opens or cuts; anyone lists; an agent never opens", async () => {
  const st = fakeStore(), c = let_("grokbot", "General", "read for 7 days") as never;
  for (const who of [{ id: "x", admin: false, agent: false }, { id: "a", admin: true, agent: true }]) {
    assert.match(await openConnection(st, who, c, SP, NOW, true), /Only an admin/);
    assert.match(await cutServer(st, who, "grokbot", NOW), /Only an admin/);
  }
  assert.equal(st.m.size, 0);
  assert.match(await openConnection(st, ADMIN, c, SP, NOW, true), /🔓/);
});

test("162/2 the edge of the time limit, exactly", async () => {
  const st = fakeStore();
  await openConnection(st, ADMIN, let_("grokbot", "General", "read for 7 days") as never, SP, NOW, true);
  const end = NOW + 7 * DAY;
  assert.equal(await scopeRefusal(st, "grokbot", SP, "s-open", "read", end - 1), null);
  assert.match((await scopeRefusal(st, "grokbot", SP, "s-open", "read", end))!, /has ended/);
  assert.match((await scopeRefusal(st, "grokbot", SP, "s-open", "read", end + 1))!, /has ended/);
  assert.match((await scopeRefusal(st, "grokbot", SP, "s-open", "read", NOW - 1))!, /not valid yet/); // a clock that ran backwards
  assert.match((await scopeRefusal(st, "grokbot", SP, "s-open", "read", NaN))!, /clock/);
  // an entry exists, so a Space it does not name is refused too, even an open one
  assert.match((await scopeRefusal(st, "grokbot", SP, "s-priv", "read", NOW + 1))!, /not opened/);
});

test("162/2 read does not let it change; change lets it read", async () => {
  const st = fakeStore();
  await openConnection(st, ADMIN, let_("a", "General", "read for 1 day") as never, SP, NOW, true);
  assert.match((await scopeRefusal(st, "a", SP, "s-open", "write", NOW + 1))!, /may not do that/);
  await openConnection(st, ADMIN, let_("a", "General", "change for 1 day") as never, SP, NOW, true);
  assert.equal(await scopeRefusal(st, "a", SP, "s-open", "write", NOW + 1), null);
  assert.equal(await scopeRefusal(st, "a", SP, "s-open", "read", NOW + 1), null);
  assert.equal((await readScope(st, "a") as { entries: unknown[] }).entries.length, 1); // opening again replaces, never adds up
});

test("162/2 a private Space opens only when named, and only for people still in it", async () => {
  const st = fakeStore();
  const txt = await openConnection(st, ADMIN, let_("a", "connors space", "read for 2 hours") as never, SP, NOW, true);
  assert.doesNotMatch(txt, /Connor/); // a shared screen never carries a private name
  assert.match(txt, /a private Space/);
  assert.equal(await scopeRefusal(st, "a", SP, "s-priv", "read", NOW + 1), null);
  const left = SP.map((s) => (s.id === "s-priv" ? { ...s, memberIds: ["someone"] } : s));
  assert.match((await scopeRefusal(st, "a", left, "s-priv", "read", NOW + 1))!, /no longer in that Space/);
  const unknownMembers = spaceRefs([{ id: "s-priv", name: "Connor's Space", kind: "channel" }], ["connors-space"])!;
  assert.match((await scopeRefusal(st, "a", unknownMembers, "s-priv", "read", NOW + 1))!, /could not tell who is in/);
  const list = await connectionsText(st, ["a"], NOW, true);
  assert.doesNotMatch(list, /Connor/);
  assert.match(await connectionsText(st, ["a"], NOW, false), /Connor's Space/);
});

test("162/2 cutting refuses at once, also in the middle of a job; renewing never makes it longer", async () => {
  const st = fakeStore();
  await openConnection(st, ADMIN, let_("a", "General", "read for 7 days") as never, SP, NOW, true);
  assert.equal(await scopeRefusal(st, "a", SP, "s-open", "read", NOW + 1), null); // the job starts
  assert.match(await cutServer(st, ADMIN, "a", NOW + 2), /cut off/);
  assert.match((await scopeRefusal(st, "a", SP, "s-open", "read", NOW + 3))!, /was cut/); // the very next call
  assert.match(await cutServer(st, ADMIN, "a", NOW + 9), /cut off/); // cutting twice keeps the first time
  assert.equal(((await readScope(st, "a")) as { entries: { conn: { cutAt: number } }[] }).entries![0]!.conn.cutAt, NOW + 2);
  assert.match(await connectionsText(st, ["a"], NOW + 3, false), /cut off/);
  const e = ((await readScope(st, "a")) as { entries: { conn: Parameters<typeof renew>[0] }[] }).entries![0]!.conn;
  assert.equal(renew(e, NOW + 5, { stillAllowedSpaceIds: ["s-open"] }).reason, "connection_cut");
});

test("162/2 nothing on record is not the same as unreadable, and unreadable is refused", async () => {
  const st = fakeStore();
  assert.deepEqual(await readScope(st, "a"), { ok: true, entries: null });
  assert.match(await cutServer(st, ADMIN, "a", NOW), /Nothing is on record/);
  for (const junk of ["x", 5, {}, [{}], [{ conn: { id: "i", spaceIds: [], actions: ["read"], createdAt: "1", expiresAt: 2, ttlMs: 1, cutAt: null, personId: "p" }, spaceName: "n", priv: false }]]) {
    st.m.set(scopeKey("a"), junk);
    assert.deepEqual(await readScope(st, "a"), { ok: false });
    assert.match((await scopeRefusal(st, "a", SP, "s-open", "read", NOW))!, /could not be read/); // even for a shared Space
    assert.match(await cutServer(st, ADMIN, "a", NOW), /could not be read/);
    assert.match(await openConnection(st, ADMIN, let_("a", "General", "read for 1 day") as never, SP, NOW, true), /could not be read or saved/);
    assert.equal(st.m.get(scopeKey("a")), junk); // never written over
    assert.match(await connectionsText(st, ["a"], NOW, false), /could not be read/);
  }
  const broken = { get: async () => { throw new Error("down"); } };
  assert.deepEqual(await readScope(broken, "a"), { ok: false });
  assert.match((await scopeRefusal(broken, "a", SP, "s-open", "read", NOW))!, /could not be read/);
});

test("162/2 two people changing it at once: both land", async () => {
  const st = fakeStore();
  const rs = await Promise.all(["General", "Connor's Space", "dm"].map((sp) => openConnection(st, ADMIN, let_("a", sp, "read for 1 day") as never, SP, NOW, false)));
  assert.ok(rs.every((r) => r.includes("🔓")), rs.join("|"));
  assert.equal((await readScope(st, "a") as { entries: unknown[] }).entries.length, 3);
  await Promise.all([cutServer(st, ADMIN, "a", NOW + 1), openConnection(st, ADMIN, let_("a", "General", "read for 1 day") as never, SP, NOW + 1, false)]);
  const e = (await readScope(st, "a") as { entries: unknown[] }).entries;
  assert.equal(e.length, 3); // no entry lost
});

test("162/2 a server or Space with an odd name", async () => {
  const st = fakeStore();
  for (const server of ["__proto__", "constructor", "a/b c", "ünï😀", "x'*[y](z)"]) {
    const cmd = parseScopeCommand(`let ${server} read General for 1 day`, [server])!;
    assert.equal(cmd.kind, "let", server);
    await openConnection(st, ADMIN, cmd as never, SP, NOW, false);
    assert.equal(await scopeRefusal(st, server, SP, "s-open", "read", NOW + 1), null);
    assert.equal(await scopeRefusal(st, "other", SP, "s-open", "read", NOW + 1), null); // no leak to another name
  }
  assert.equal(st.m.size, 5); // five distinct keys
  const odd = spaceRefs([{ id: "1", name: "Q&A | *new*\n`x`", kind: "channel" }, { id: "2", name: "Same", kind: "channel" }, { id: "3", name: "same!", kind: "channel" }, { id: 4 as never, name: "bad" }, null as never], [])!;
  assert.equal(odd.length, 3);
  assert.equal(findSpace(odd, "same").why, "several"); // two matches is no match
  assert.equal(findSpace(odd, "Same").space!.id, "2"); // an exact name wins
  assert.equal(findSpace(odd, "").why, "none");
  const t = await openConnection(st, ADMIN, parseScopeCommand("let a read Q&A for 1 day", ["a"]) as never, odd, NOW, false);
  assert.match(t, /found no Space/);
  assert.match(await connectionsText(st, ["a"], NOW, false), /no entry/);
  assert.equal(spaceRefs("nope"), null);
  assert.equal(spaceRefs([]) !.length, 0);
  assert.match(await openConnection(st, ADMIN, let_("a", "General", "read for 1 day") as never, null, NOW, false), /could not read the list/);
});

test("162/2 a refusal never carries the words of the question", async () => {
  const st = fakeStore();
  const r = await scopeRefusal(st, "grokbot", SP, "s-dm", "read", NOW);
  assert.ok(r && r.includes("grokbot") && r.includes("dm"));
});

test("162/2 cutting and opening do not depend on the pause: nothing in the module reads it", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../src/connection-scope.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /paus/i);
  const st = fakeStore();
  await openConnection(st, ADMIN, let_("a", "General", "read for 1 day") as never, SP, NOW, true);
  assert.match(await cutServer(st, ADMIN, "a", NOW + 1), /cut off/);
});

test("162/2 a throw in the store never escapes the check", async () => {
  const bad = { get: async () => { throw new Error("boom"); }, put: async () => { throw new Error("boom"); }, transaction: async () => { throw new Error("boom"); } };
  assert.match(await openConnection(bad as never, ADMIN, let_("a", "General", "read for 1 day") as never, SP, NOW, true), /could not be read or saved/);
  assert.match(await cutServer(bad as never, ADMIN, "a", NOW), /could not be read/);
});
