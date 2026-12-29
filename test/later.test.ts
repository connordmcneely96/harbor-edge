// Runway 306: put a card off, get it back once, and keep the phone quiet at night.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { backAlert, heldAlert, quietNow, readQuiet, snoozeOk } from "../src/later.ts";
import { newVapid } from "../src/push.ts";
import { trackerId } from "../src/sprints.ts";
import worker from "../src/worker.ts";
// @ts-expect-error plain browser module
import { awake, backWord, choices, rank } from "../harbor-app/later.js";

const CT = "America/Chicago", at = (h: number, m = 0) => Date.UTC(2026, 11, 29, h + 6, m); // winter: UTC-6
describe("the rules", () => {
  test("quiet hours follow the person's own clock, across midnight too", () => {
    const night = { on: true, from: 22 * 60, to: 7 * 60, tz: CT };
    assert.deepEqual([21, 22, 23.99, 30, 31].map((h) => quietNow(night, at(Math.floor(h), Math.round((h % 1) * 60)))), [false, true, true, true, false]);
    assert.equal(quietNow({ ...night, on: false }, at(23)), false); assert.equal(quietNow(null, at(23)), false);
    assert.equal(quietNow({ on: true, from: 540, to: 1020, tz: CT }, at(12)), true); assert.equal(quietNow({ on: true, from: 540, to: 1020, tz: CT }, at(17)), false);
    for (const bad of [null, {}, { on: true, from: 1, to: 1, tz: CT }, { on: true, from: -1, to: 5, tz: CT }, { on: true, from: 1, to: 1440, tz: CT }, { on: true, from: 1, to: 5, tz: "Mars/Base" }, { on: "yes", from: 1, to: 5, tz: CT }]) assert.equal(readQuiet(bad), null);
  });
  test("a return time is ahead, and within a month", () => { const n = at(12); assert.equal(snoozeOk(n + 3_600_000, n), true); for (const bad of [n, n - 1, n + 40 * 86_400_000, NaN, "1", null, n + 3_600_000.5]) assert.equal(snoozeOk(bad, n), false); });
  test("many held alerts become one; one keeps its own words", () => {
    assert.equal(heldAlert([], "h"), null); assert.deepEqual(heldAlert([{ title: "A", body: "b", url: "u" }], "h"), { level: "normal", title: "A", body: "b", url: "u" });
    const m = heldAlert(["A", "B", "C", "D", "E", "E"].map((title) => ({ title, body: "" })), "h")!; assert.equal(m.title, "6 alerts while it was quiet"); assert.equal(m.body, "E\nD\nC\nB\nand 1 more"); assert.equal(m.url, "h");
    assert.equal(backAlert(["x"], "h").body, "x"); assert.equal(backAlert(["x", "y"], "h").title, "2 cards are back");
  });
});
describe("in the app", () => {
  test("the moments on offer make sense at any hour", () => {
    const l = (d: Date) => choices(d).map((c: any) => c.label), tue = new Date(2026, 11, 29, 12);
    assert.deepEqual(l(tue), ["In 3 hours", "Tonight", "Tomorrow", "Monday"]); assert.deepEqual(l(new Date(2026, 11, 29, 20)), ["In 3 hours", "Tomorrow", "Monday"]); assert.deepEqual(l(new Date(2027, 0, 3, 20)), ["In 3 hours", "Tomorrow"], "on Sunday, Monday is tomorrow");
    const mon = choices(tue).at(-1); assert.equal(new Date(mon.until).getDay(), 1); assert.equal(new Date(mon.until).getHours(), 8); assert.equal(new Date(choices(new Date(2026, 11, 28, 9)).at(-1).until).getDate(), 4, "on Monday it means the next one");
    for (let h = 0; h < 24; h++) for (const c of choices(new Date(2026, 11, 29, h))) assert.ok(c.until > +new Date(2026, 11, 29, h));
    assert.equal(backWord(+new Date(2026, 11, 29, 19), tue), "today 19:00"); assert.equal(backWord(+new Date(2026, 11, 30, 8), tue), "tomorrow 08:00");
  });
  test("what holds others up comes first", () => {
    const c = (id: string, kind: string, priority: string, since: number) => ({ id, kind, priority, since });
    assert.deepEqual(rank([c("a", "card", "P2", 1), c("b", "card", "P1", 9), c("c", "spec", "P2", 9), c("d", "card", "P1", 2), c("e", "card", "P0", 9), c("f", "card", "P1", 99)], ["f"]).map((x: any) => x.id), ["c", "e", "f", "d", "b", "a"]);
  });
  test("a card put off leaves the list and the count, and returns by itself", () => {
    const d = { queue: { cards: 2, specs: 1, queued: 0 }, decide: [{ id: "a", kind: "card" }, { id: "b", kind: "card" }, { id: "s", kind: "spec" }], later: { a: 100, s: 200 }, back: [] };
    const w = awake(d, 50); assert.deepEqual([w.decide.map((x: any) => x.id), w.put.map((x: any) => x.id), w.queue.cards, w.queue.specs], [["b"], ["a", "s"], 1, 0]);
    const v = awake(d, 150); assert.deepEqual([v.put.length, v.queue.cards], [1, 2]); assert.equal(awake(null), null); assert.equal(awake({ decide: [{ id: "a" }] }).decide.length, 1);
  });
});

async function setup() {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>();
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, list: async ({ prefix = "" } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix)).sort()), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "s.example.com", WEB_DOMAIN: "app.example.com" } as never) as any;
  for (const [id, s] of [["one", "posted"], ["two", "spec"], ["gone", "skipped"]]) db.prepare("INSERT INTO items (id, title, status, card) VALUES (?, ?, ?, ?)").run(id!, id!, s!, JSON.stringify({ proposal_title: `Card ${id}` }));
  const sent: [string, any][] = []; const real = b.pushTo.bind(b);
  b.pushTo = async (a: any, to: any[]) => { const r = await real(a, to); if (r !== "Harbor app held (quiet hours)" && to.length) for (const s of to) sent.push([s.memberId, a]); return r; };
  kv.set("push:vapid", await newVapid()); kv.set("push:subs", ["me", "kurt"].map((m) => ({ endpoint: `https://not-a-push-host.invalid/${m}`, p256dh: "x", auth: "x", memberId: m, at: 0 })));
  return { b, db, kv, sent, one: trackerId("one"), two: trackerId("two"), gone: trackerId("gone") };
}
describe("Harbor keeps the promise", () => {
  test("a snooze is one person's own, comes back once, and changes nothing else", async () => {
    const { b, db, sent, one, two, gone } = await setup(), t = Date.now() + 3_600_000;
    assert.equal((await b.snooze("me", one, t)).ok, true); assert.deepEqual((await b.laterOf("me")).later, { [one]: t }); assert.deepEqual((await b.laterOf("kurt")).later, {});
    assert.equal((await b.snooze("me", gone, t)).status, 404); assert.equal((await b.snooze("me", one, Date.now() - 5)).status, 400);
    await b.dueTick(); assert.equal(sent.length, 0);
    await b.snooze("me", two, t); await b.dueTick(t + 1); await b.dueTick(t + 2);
    assert.equal(sent.length, 1, "two cards, one alert, once"); assert.equal(sent[0]![0], "me"); assert.equal(sent[0]![1].title, "2 cards are back");
    assert.deepEqual(db.prepare("SELECT status FROM items ORDER BY id").all().map((r: any) => r.status), ["skipped", "posted", "spec"]);
    await b.snooze("me", one, t + 9e6); await b.dueTick(t + 1e7); assert.equal(sent.length, 2, "put off again, told again");
    await b.snooze("me", one, null); assert.deepEqual(await b.laterOf("me"), { later: { [two]: t }, back: [] });
  });
  test("a card decided while it slept never comes back", async () => {
    const { b, db, sent, one } = await setup(), t = Date.now() + 3_600_000; await b.snooze("me", one, t); db.prepare("UPDATE items SET status = 'promoted' WHERE id = 'one'").run();
    await b.dueTick(t + 1); assert.equal(sent.length, 0); assert.deepEqual(await b.laterOf("me"), { later: {}, back: [] });
  });
  test("quiet hours hold one person's alerts and hand them over together", async () => {
    const { b, kv, sent } = await setup(), n = new Date(), m = n.getUTCHours() * 60 + n.getUTCMinutes();
    await b.setQuiet("me", { on: true, from: (m + 1430) % 1440, to: (m + 60) % 1440, tz: "UTC" });
    for (const title of ["Spec waiting", "PR ready"]) await b.pushAll({ level: "high", title, body: "x" });
    assert.deepEqual(kv.get("push:held:me").map((h: any) => h.title), ["Spec waiting", "PR ready"]); assert.equal(kv.has("push:held:kurt"), false);
    await b.pushAll({ level: "quiet", title: "ping", body: "" }); assert.equal(kv.get("push:held:me").length, 2, "what never buzzed isn't held either");
    await b.dueTick(); assert.equal(kv.get("push:held:me").length, 2); sent.length = 0;
    await b.setQuiet("me", { on: false, from: 0, to: 60, tz: "UTC" }); assert.deepEqual(sent.map(([w, a]) => [w, a.title]), [["me", "2 alerts while it was quiet"]]); assert.equal(kv.has("push:held:me"), false);
  });
  test("people only", async () => {
    const env = { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", WEB_DOMAIN: "app.example.com" } as never;
    const post = (h: Record<string, string>) => worker.fetch!(new Request("https://lld-team.spaces.example.com/api/v1/decide/later", { method: "POST", headers: { "content-type": "application/json", ...h }, body: "{}" }) as never, env, { waitUntil() {} } as never) as Promise<Response>;
    const origin = "https://app.example.com"; assert.equal((await post({})).status, 403); assert.equal((await post({ origin, authorization: "Bearer k" })).status, 403); assert.equal((await post({ origin })).status, 401);
  });
});
