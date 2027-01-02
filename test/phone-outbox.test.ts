// Runway 311: ideas, messages and votes written with no signal are sent once, in order, when it returns.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { LOST_MS, put, next, settle, edit, remove, summary, save, read, type Item, type NewItem } from "../src/phone-outbox.ts";

const t0 = 1_700_000_000_000;
const idea = (key: string, thread: string, text: string): NewItem => ({ key, kind: "idea", thread, text });
const message = (key: string, thread: string, text: string): NewItem => ({ key, kind: "message", thread, text });
const vote = (key: string, thread: string, card: string, cardVersion: string | number): NewItem => ({ key, kind: "vote", thread, card, cardVersion });

describe("put", () => {
  test("adds ideas, messages and votes; a merge is refused in one line", () => {
    const list: Item[] = [];
    assert.equal(put(list, idea("a", "t1", "first"), t0).ok, true);
    assert.equal(put(list, message("b", "t2", "second"), t0 + 1).ok, true);
    assert.equal(put(list, vote("c", "t1", "card-1", 4), t0 + 2).ok, true);
    assert.equal(list.length, 3);
    const no = put(list, { key: "m", kind: "merge", thread: "t1" } as never, t0 + 3);
    assert.equal(no.ok, false);
    assert.ok(!String((no as { error: string }).error).includes("\n"));
    assert.equal(list.length, 3);
  });
  test("the same key twice is one item and the first words stay", () => {
    const list: Item[] = [];
    assert.equal((put(list, idea("a", "t1", "first"), t0) as { repeated: boolean }).repeated, false);
    const again = put(list, idea("a", "t1", "changed"), t0 + 1);
    assert.equal(again.ok, true);
    assert.equal((again as { repeated: boolean }).repeated, true);
    assert.equal(list.length, 1);
    assert.equal(list[0]!.text, "first");
  });
  test("empty and wrong fields are errors, not guesses", () => {
    const list: Item[] = [];
    for (const bad of [
      null,
      {},
      { key: "", kind: "idea", thread: "t", text: "x" },
      { key: "a", kind: "idea", thread: "", text: "x" },
      { key: "a", kind: "idea", thread: "t", text: "  " },
      { key: "a", kind: "vote", thread: "t", card: "c" },
      { key: "a", kind: "vote", thread: "t", card: "c", cardVersion: "" },
      { key: "a", kind: "idea", thread: "t", body: "x" },
    ]) assert.equal(put(list, bad as never, t0).ok, false, JSON.stringify(bad));
    assert.equal(list.length, 0);
    assert.equal(put(list, idea("a", "t", "ok"), Number.NaN).ok, false);
  });
  test("odd characters in words, names and keys are kept exactly", () => {
    const list: Item[] = [];
    const text = "  ¡Hola!\n日本語 🚀 <b>\"x\"</b>  ";
    const key = "key/🚀?a=1&b=2 #\n";
    const thread = "thréad/日本語";
    assert.equal(put(list, idea(key, thread, text), t0).ok, true);
    assert.equal(list[0]!.text, text);
    assert.equal(list[0]!.key, key);
    assert.equal(list[0]!.thread, thread);
  });
});

describe("next and the retry times", () => {
  test("two ideas and a vote go out once each, in order", () => {
    const list: Item[] = [];
    put(list, idea("a", "t1", "one"), t0);
    put(list, idea("b", "t2", "two"), t0 + 1);
    put(list, vote("c", "t3", "card", 1), t0 + 2);
    const seen: string[] = [];
    for (const now of [t0 + 10, t0 + 11, t0 + 12]) {
      const r = next(list, now);
      assert.equal(r.ok, true);
      const it = (r as { item: Item }).item;
      assert.ok(it);
      seen.push(it.key);
      assert.equal(settle(list, it.key, { outcome: "sent" }, now).ok, true);
    }
    assert.deepEqual(seen, ["a", "b", "c"]);
    assert.equal(list.length, 0);
    assert.equal((next(list, t0 + 13) as { item: Item | null }).item, null);
  });
  test("one at a time for each thread, oldest first across threads", () => {
    const list: Item[] = [];
    put(list, idea("a1", "A", "one"), t0);
    put(list, idea("a2", "A", "two"), t0 + 1);
    put(list, idea("b1", "B", "three"), t0 + 2);
    assert.equal((next(list, t0 + 10) as { item: Item }).item.key, "a1");
    assert.equal((next(list, t0 + 10) as { item: Item }).item.key, "b1");
    assert.equal((next(list, t0 + 10) as { item: Item | null }).item, null);
    settle(list, "a1", { outcome: "sent" }, t0 + 11);
    assert.equal((next(list, t0 + 12) as { item: Item }).item.key, "a2");
  });
  test("a lost answer waits 5s, 30s, 5m, then every 30m, and keeps the same key", () => {
    const list: Item[] = [];
    put(list, message("m", "t", "hello"), t0);
    const waits = [5_000, 30_000, 300_000, 1_800_000, 1_800_000];
    let now = t0;
    for (const wait of waits) {
      const r = next(list, now) as { item: Item };
      assert.equal(r.item.key, "m");
      const s = settle(list, "m", { outcome: "no answer" }, now);
      assert.equal(s.ok, true);
      assert.equal((s as { item: Item }).item.state, "no_answer");
      assert.equal((s as { item: Item }).item.dueAt, now + wait);
      assert.equal((next(list, now + wait - 1) as { item: Item | null }).item, null, `before ${wait}`);
      now += wait;
    }
    assert.equal(list.length, 1);
  });
  test("a refused item waits for the person and is not retried by next", () => {
    const list: Item[] = [];
    put(list, idea("a", "t", "one"), t0);
    next(list, t0);
    const r = settle(list, "a", { outcome: "refused", reason: "No inbox here." }, t0 + 1);
    assert.equal(r.ok, true);
    assert.equal((r as { item: Item }).item.state, "refused");
    assert.equal((r as { item: Item }).item.reason, "No inbox here.");
    assert.equal((next(list, t0 + 10_000_000) as { item: Item | null }).item, null);
    assert.equal(summary(list), "1 needs you");
  });
  test("a vote on a changed card comes back and waits; an edit gives it a new key", () => {
    const list: Item[] = [];
    put(list, vote("v", "t", "card-9", 2), t0);
    assert.equal((next(list, t0) as { item: Item }).item.cardVersion, 2);
    const r = settle(list, "v", { outcome: "card changed" }, t0 + 1);
    assert.equal(r.ok, true);
    assert.equal((r as { item: Item }).item.state, "refused");
    assert.equal((r as { item: Item }).item.reason, "This card changed. Look again");
    assert.equal(summary(list), "1 needs you");
    assert.equal((next(list, t0 + 999_999) as { item: Item | null }).item, null);
    assert.equal(edit(list, "v", { cardVersion: 3 }, t0 + 2).ok, true);
    assert.notEqual(list[0]!.key, "v");
    assert.equal(list[0]!.state, "waiting");
    assert.equal(list[0]!.cardVersion, 3);
    assert.equal(list[0]!.reason, undefined);
    const sent = next(list, t0 + 3) as { item: Item };
    assert.equal(sent.item.key, list[0]!.key);
  });
});

describe("settle, edit and remove", () => {
  test("sent removes; unknown key is not on record, not nothing", () => {
    const list: Item[] = [];
    put(list, idea("a", "t", "one"), t0);
    next(list, t0);
    assert.equal(settle(list, "a", { outcome: "sent" }, t0 + 1).ok, true);
    assert.equal(list.length, 0);
    const gone = settle(list, "a", { outcome: "sent" }, t0 + 2);
    assert.equal(gone.ok, false);
    assert.match((gone as { error: string }).error, /not on record/);
  });
  test("edit and remove refuse while an item is being sent", () => {
    const list: Item[] = [];
    put(list, idea("a", "t", "one"), t0);
    next(list, t0);
    const e = edit(list, "a", { text: "two" }, t0 + 1);
    assert.equal(e.ok, false);
    const r = remove(list, "a");
    assert.equal(r.ok, false);
    assert.equal(list[0]!.text, "one");
    assert.equal(settle(list, "a", { outcome: "sent" }, t0 + 2).ok, true);
    put(list, idea("b", "t", "one"), t0 + 3);
    next(list, t0 + 3);
    settle(list, "b", { outcome: "no answer" }, t0 + 4);
    assert.equal(edit(list, "b", { text: "two words" }, t0 + 5).ok, false, "it may have arrived: the same key with new words would be taken for a repeat");
    assert.equal(list[0]!.text, "one");
    assert.equal(remove(list, "b").ok, true);
    assert.equal(list.length, 0);
  });
  test("a reason and words are never trimmed; bad answers are refused", () => {
    const list: Item[] = [];
    put(list, idea("a", "t", "one"), t0);
    next(list, t0);
    assert.equal(settle(list, "a", { outcome: "refused", reason: "  keep  these  " }, t0 + 1).ok, true);
    assert.equal(list[0]!.reason, "  keep  these  ");
    assert.equal(settle(list, "a", { outcome: "refused", reason: "" }, t0 + 2).ok, false);
    assert.equal(settle(list, "a", { outcome: "card changed" }, t0 + 2).ok, false);
    assert.equal(settle(list, "a", { outcome: "other" } as never, t0 + 2).ok, false);
    assert.equal(edit(list, "a", { body: "x" } as never, t0 + 3).ok, false);
    assert.equal(edit(list, "a", {}, t0 + 3).ok, false);
    assert.equal(edit(list, "missing", { text: "x" }, t0 + 3).ok, false);
    assert.equal(remove(list, "missing").ok, false);
  });
});

describe("summary, save and read", () => {
  test("summary says waiting, needs you, or nothing; a bad list is not nothing", () => {
    const list: Item[] = [];
    assert.equal(summary(list), "Nothing waiting");
    put(list, idea("a", "t", "one"), t0);
    assert.equal(summary(list), "1 waiting to send");
    put(list, idea("b", "t", "two"), t0 + 1);
    put(list, idea("c", "t", "three"), t0 + 2);
    assert.equal(summary(list), "3 waiting to send");
    put(list, idea("d", "t", "four"), t0 + 3);
    next(list, t0 + 10);
    assert.equal(summary(list), "4 waiting to send");
    settle(list, "d", { outcome: "refused", reason: "No." }, t0 + 11);
    assert.equal(summary(list), "3 waiting to send, 1 needs you");
    assert.match(summary(null), /Could not read/);
    assert.match(summary([{}]), /Could not read/);
    assert.match(summary("[]"), /Could not read/);
  });
  test("saved text reads back with nothing lost, even mid-send; mid-send counts as no answer", () => {
    const list: Item[] = [];
    put(list, idea("a", "t1", "line 1\nline 2 🚀"), t0);
    put(list, vote("v", "t2", "card", "v-2"), t0 + 1);
    next(list, t0 + 2);
    const text = save(list);
    const got = read(text, t0 + 10_000);
    assert.equal(got.ok, true);
    const back = (got as { list: Item[] }).list;
    assert.equal(back.length, 2);
    assert.equal(back[0]!.text, "line 1\nline 2 🚀");
    assert.equal(back[1]!.cardVersion, "v-2");
    assert.equal(back[0]!.key, "a");
    assert.equal(back[0]!.state, "no_answer");
    const other = next(back, t0 + 10_000) as { item: Item };
    assert.equal(other.item.key, "v");
    settle(back, "v", { outcome: "sent" }, t0 + 10_000);
    assert.equal((next(back, t0 + 10_000) as { item: Item | null }).item, null);
    assert.equal((next(back, t0 + 15_000) as { item: Item }).item.key, "a");
    const waiting: Item = { ...list[0]!, state: "waiting" };
    delete waiting.sendingAt;
    const clean = read(save([waiting]), t0);
    assert.equal(clean.ok, true);
    assert.deepEqual((clean as { list: Item[] }).list[0], waiting);
  });
  test("unreadable text says so; empty saved list is a real empty list", () => {
    for (const bad of ["", "not json", "{}", "null", "[]x", JSON.stringify([{ key: "a" }])]) {
      const r = read(bad, t0);
      assert.equal(r.ok, false, bad);
      assert.match((r as { error: string }).error, /Could not read/);
    }
    const empty = read(save([]), t0);
    assert.equal(empty.ok, true);
    assert.deepEqual((empty as { list: Item[] }).list, []);
    assert.equal((next(empty.ok ? (empty as { list: Item[] }).list : [], t0) as { item: Item | null }).item, null);
  });
  test("a restart in the middle sends nothing twice under a new key", () => {
    const list: Item[] = [];
    put(list, idea("a", "t", "one"), t0);
    const first = next(list, t0 + 1) as { item: Item };
    assert.equal(first.item.key, "a");
    const saved = save(list);
    const back = (read(saved, t0 + 2) as { list: Item[] }).list;
    assert.equal(back[0]!.key, "a");
    assert.equal((next(back, t0 + 2) as { item: Item | null }).item, null);
    const again = next(back, t0 + 2 + 5_000) as { item: Item };
    assert.equal(again.item.key, "a");
    assert.equal(again.item.kind, "idea");
  });
});

describe("added in review", () => {
  const T = 1_800_000_000_000;
  const msg = (key: string, thread = "t") => ({ key, kind: "message" as const, thread, text: key });
  test("a refused message waits for the person; what came after it goes on", () => {
    const list: Item[] = []; put(list, msg("a"), T); put(list, msg("b"), T + 1);
    next(list, T + 2); settle(list, "a", { outcome: "refused", reason: "too long" }, T + 3);
    const n = next(list, T + 4); assert.equal(n.ok && n.item?.key, "b");
  });
  test("words that may already be sent can't be changed under the same key", () => {
    const list: Item[] = []; put(list, msg("a"), T); next(list, T); settle(list, "a", { outcome: "no answer" }, T);
    const e = edit(list, "a", { text: "other" }, T + 1); assert.equal(e.ok, false); if (!e.ok) assert.match(e.error, /may already have been sent/);
    assert.equal(list[0]!.text, "a"); assert.equal(remove(list, "a").ok, true);
  });
  test("a send nobody heard back from frees its thread after two minutes, with the same key", () => {
    const list: Item[] = []; put(list, msg("a"), T); next(list, T);
    const early = next(list, T + LOST_MS - 1); assert.equal(early.ok && early.item, null);
    next(list, T + LOST_MS); const again = next(list, T + LOST_MS + 5_000); assert.equal(again.ok && again.item?.key, "a");
  });
});

// Server side (runway 311, part 2): the key table in the intake. A fake table stands in for the Durable Object's SQL.
import { IntakeBrain, PHONE_KEEP_MS, PHONE_PENDING_MS } from "../src/intake.ts";

function fakeBrain() {
  const rows = new Map<string, { state: string; answer: string | null; at: number }>();
  const id = (m: unknown, k: unknown) => `${m}\u0000${k}`;
  const sql = {
    exec(q: string, ...a: unknown[]) {
      if (q.startsWith("DELETE FROM phone_keys WHERE at <")) { for (const [k, r] of rows) if (r.at < (a[0] as number)) rows.delete(k); }
      else if (q.startsWith("DELETE FROM phone_keys WHERE member")) { const r = rows.get(id(a[0], a[1])); if (r?.state === "pending") rows.delete(id(a[0], a[1])); }
      else if (q.startsWith("SELECT state, answer, at")) { const r = rows.get(id(a[0], a[1])); return { toArray: () => (r ? [r] : []) }; }
      else if (q.startsWith("INSERT INTO phone_keys")) rows.set(id(a[0], a[1]), { state: "pending", answer: null, at: a[2] as number });
      else if (q.startsWith("UPDATE phone_keys SET state = 'done'")) { const r = rows.get(id(a[2], a[3])); if (r) { r.state = "done"; r.answer = a[0] as string; r.at = a[1] as number; } }
      else throw new Error(`unexpected sql: ${q}`);
      return { toArray: () => [] };
    },
  };
  const brain = { ctx: { storage: { sql } }, phoneDone: (IntakeBrain.prototype as never as { phoneDone: unknown }).phoneDone };
  const call = <T>(name: string, ...args: unknown[]) => ((IntakeBrain.prototype as never as Record<string, (...x: unknown[]) => T>)[name]!).apply(brain, args);
  return { rows, take: (m: string, k: string, now: number) => call<{ state: string; answer?: { outcome: string; reason?: string } }>("phoneTake", m, k, now), done: (m: string, k: string, a: unknown, now: number) => call<void>("phoneDone", m, k, a, now), release: (m: string, k: string) => call<void>("phoneRelease", m, k) };
}

describe("phone keys on the server (311)", () => {
  test("the same key again gives the first answer and lets nothing through", () => {
    const b = fakeBrain();
    assert.equal(b.take("u1", "k", t0).state, "new");
    assert.equal(b.take("u1", "k", t0 + 1000).state, "busy"); // another window while it is in flight
    b.done("u1", "k", { outcome: "sent" }, t0 + 2000);
    for (let i = 0; i < 3; i++) assert.deepEqual(b.take("u1", "k", t0 + 3000 + i), { state: "done", answer: { outcome: "sent" } });
    assert.equal(b.take("u2", "k", t0).state, "new"); // a key belongs to one person
  });
  test("a card that changed keeps its answer too, and a release frees only a send that never left", () => {
    const b = fakeBrain();
    b.take("u1", "v", t0); b.done("u1", "v", { outcome: "card changed", reason: "This card changed. Look again." }, t0);
    assert.equal(b.take("u1", "v", t0 + 5).answer?.outcome, "card changed");
    b.release("u1", "v"); assert.equal(b.take("u1", "v", t0 + 6).state, "done"); // done is never released
    b.take("u1", "w", t0); b.release("u1", "w"); assert.equal(b.take("u1", "w", t0 + 1).state, "new");
  });
  test("a key in flight for a minute is a lost answer: never sent again on a guess", () => {
    const b = fakeBrain(); b.take("u1", "k", t0);
    assert.equal(b.take("u1", "k", t0 + PHONE_PENDING_MS - 1).state, "busy");
    const lost = b.take("u1", "k", t0 + PHONE_PENDING_MS); assert.equal(lost.state, "done"); assert.equal(lost.answer?.outcome, "refused"); assert.match(lost.answer?.reason ?? "", /Could not tell/);
    assert.equal(b.take("u1", "k", t0 + PHONE_PENDING_MS + 1).state, "done");
  });
  test("a key lives 30 days from its answer, to the millisecond", () => {
    const b = fakeBrain(); b.take("u1", "k", t0); b.done("u1", "k", { outcome: "sent" }, t0);
    assert.equal(b.take("u1", "k", t0 + PHONE_KEEP_MS).state, "done");
    assert.equal(b.take("u1", "k", t0 + PHONE_KEEP_MS + 1).state, "new");
  });
});

// Review: every message, idea and vote now goes through this one door, so the whole way is tested with the real key table.
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.ts";
import { trackerId } from "../src/sprints.ts";
function door() {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>([["poll:p1", { itemId: "item1" }]]), sent: { path: string; body: any }[] = [], w = { sent, answer: 200, kv, db, brain: null as any, send: null as any };
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), list: async ({ prefix }: { prefix: string }) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), getAlarm: async () => 1, setAlarm: async () => {} } };
  w.brain = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "s.e.com", BUILD_REPOS: "o/r", INTAKE_GH_REPO: "o/r" } as never);
  db.prepare("INSERT INTO items (id, title, status) VALUES ('item1','T','posted')").run();
  const env = { APEX_DOMAIN: "s.e.com", AGENT_ORG: "lld-team", WEB_DOMAIN: "app.e.com", INTAKE: { idFromName: () => "x", get: () => w.brain }, HARBOR: { testFetch: async (r: Request) => {
    const path = new URL(r.url).pathname; if (path === "/v1/me") return Response.json({ member: { id: "u1", displayName: "C", kind: "human" } });
    if (w.answer !== 200) return new Response("no", { status: w.answer }); sent.push({ path, body: await r.json() }); return Response.json({ message: { id: `m${sent.length}` } });
  } } };
  w.send = async (body: unknown) => { const r = await worker.fetch!(new Request("https://lld-team.s.e.com/api/v1/phone/send", { method: "POST", headers: { "content-type": "application/json", origin: "https://app.e.com", cookie: "s=1" }, body: JSON.stringify(body) }) as never, env as never, { waitUntil() {} } as never); return { status: r.status, ...(await r.json() as object) } as any; };
  return w;
}
describe("the door for what the phone sends (311, review)", () => {
  const vote = (key: string, over = {}) => ({ key, kind: "vote", thread: "sp1/p1", card: `${trackerId("item1")}:1`, cardVersion: "card:p1", ...over });
  test("a long message goes out whole, once, into its thread", async () => {
    const d = door(), text = "ü".repeat(50_000), one = await d.send({ key: "a", kind: "message", thread: "sp1/r1", text });
    assert.equal(one.outcome, "sent"); assert.equal(one.messageId, "m1"); const again = await d.send({ key: "a", kind: "message", thread: "sp1/r1", text }); assert.equal(again.repeated, true); assert.equal(again.messageId, "m1");
    assert.equal(d.sent.length, 1); assert.equal(d.sent[0]!.path, "/v1/spaces/sp1/messages"); assert.deepEqual(d.sent[0]!.body, { threadRoot: "r1", body: text, actingMode: "direct" });
  });
  test("a vote is cast; new buttons mean the card changed; a decided card says so", async () => {
    const d = door(); assert.equal((await d.send(vote("v1"))).outcome, "sent"); assert.equal(d.sent[0]!.path, "/v1/spaces/sp1/messages/p1/poll/votes"); assert.equal(d.sent[0]!.body.answerId, 1);
    d.kv.set("poll:p2", { itemId: "item1" }); assert.equal((await d.send(vote("v2"))).outcome, "card changed");
    d.db.prepare("UPDATE items SET status = 'building'").run(); const r = await d.send(vote("v3")); assert.equal(r.outcome, "refused"); assert.match(r.reason, /not waiting any more/); assert.equal(d.sent.length, 1);
  });
  test("Rowboat asleep: nothing is lost and the same key goes later; a lost vote is sent again, a lost message is not", async () => {
    const d = door(); d.answer = 503; assert.equal((await d.send({ key: "a", kind: "idea", thread: "sp2", text: "x" })).outcome, "no answer"); d.answer = 200; assert.equal((await d.send({ key: "a", kind: "idea", thread: "sp2", text: "x" })).outcome, "sent");
    const old = Date.now() - PHONE_PENDING_MS - 1; for (const k of ["lv", "lm"]) d.brain.phoneTake("u1", k, old);
    assert.equal((await d.send(vote("lv"))).outcome, "sent"); const m = await d.send({ key: "lm", kind: "message", thread: "sp1", text: "x" }); assert.equal(m.outcome, "refused"); assert.match(m.reason, /Could not tell/);
  });
});
