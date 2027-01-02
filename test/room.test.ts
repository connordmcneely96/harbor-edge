// The Claude room (src/room.ts): what leaves Harbor, who may post back, and that it stops for a public repo.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { mayPost, parseRoomPost, renderRoom, ROOM_MAX, roomTarget, scrub, type RoomMember, type RoomMessage } from "../src/room.ts";
import { IntakeBrain } from "../src/intake.ts";

const T = "01MAJNZEDETQ1S4XHB6YQ05T9Y";
const members: RoomMember[] = [
  { id: "u", displayName: "Connor", kind: "human" }, { id: "g", displayName: "Chief of Staff - Grok", ownerId: "u" },
  { id: "m", displayName: "Gemini Agent", ownerId: "u" }, { id: "n", displayName: "Gemini Two", ownerId: "u" },
];
const msg = (offset: number, body: string, more: Partial<RoomMessage> = {}): RoomMessage => ({ id: `M${offset}`, author: { memberId: "u" }, body, postedAt: "2026-12-24T18:00:00Z", offset, ...more });
const room = (messages: RoomMessage[], more = {}) => renderRoom({ messages, members, status: "▶️ Running.", notes: [], at: "now", ...more });

describe("what leaves Harbor", () => {
  test("keys are masked, wherever they sit", () => {
    const fake = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0U1v";
    for (const s of [`rbk_${fake}`, `crsr_${fake}`, `ghp_${fake}`, `github_pat_${fake}`, `sk-ant-${fake}`, `AIza${fake}`, `Bearer ${fake}`, `password: hunter22x`, `the api key is ${fake}`, `eyJhbGciOiJI.eyJzdWIiOiIx.c2ln`, `-----BEGIN PRIVATE KEY-----\n${fake}`]) {
      const out = room([msg(1, `here ${s} ok`)]);
      assert.doesNotMatch(out, /A1b2C3d4|hunter22x|eyJhbGci/, s.slice(0, 14));
    }
  });
  test("a key that straddles the length cut doesn't leak its start", () => {
    assert.doesNotMatch(room([msg(1, `${"x".repeat(13_990)} rbk_A1b2C3d4E5f6G7h8`)]), /rbk_/);
  });
  test("no text can start a builder or ping anyone: every @ is broken, in names, words and status", () => {
    const out = renderRoom({ messages: [msg(1, "[@Claude](#member:c) and @claude, @connordmcneely96")], members: [...members, { id: "x", displayName: "@claude", ownerId: "u" }], status: "@claude hi", notes: ["@claude"], at: "now" });
    assert.doesNotMatch(out, /@(?!\u200b)/);
    assert.match(scrub("[@Claude](#member:c) go"), /^@\u200bClaude go$/);
  });
  test("newest messages win the space, shown oldest first; deleted ones are gone", () => {
    const many = Array.from({ length: 150 }, (_, i) => msg(i + 1, `n${i + 1}. ${"y".repeat(1_500)}`));
    const out = room([...many, msg(151, "", { deletedAt: "x" })]);
    assert.ok(out.length <= ROOM_MAX + 100, String(out.length));
    assert.ok(out.includes("n150.") && !out.includes("> n1."));
    assert.ok(out.indexOf("n149.") < out.indexOf("n150."));
    assert.match(out, /older messages are left out/);
  });
  test("a one-time link is copied without its code, an ordinary link whole", () => {
    const out = room([msg(1, "Open https://x.test/connect?n=oSjv9iYGgmCDaKZtf7Ps and https://x.test/map?from=-746.7,498.7&page=2")]);
    assert.doesNotMatch(out, /oSjv9iYG/);
    assert.match(out, /map\?from=-746\.7,498\.7&page=2/);
  });
  test("a long recent answer stays whole, an old one is shortened, and a patch is only named", () => {
    const long = `start ${"z".repeat(9_000)} end`;
    assert.match(room([msg(1, long)]), /z end/);
    const later = Array.from({ length: 12 }, (_, i) => msg(i + 2, `${i} ${"k".repeat(1_900)}`)); // short ones no longer use up a place
    assert.doesNotMatch(room([msg(1, long), ...later]), /z end/);
    const out = room([msg(1, `ready\n\n\`\`\`\`diff\n+a\n\`\`\`\n+b\n\`\`\`\`\nthanks`)]);
    assert.match(out, /ready[\s\S]*\[patch, \d+ characters\][\s\S]*thanks/);
    assert.doesNotMatch(out, /\+b/);
  });
  test("a reply names its thread, so an answer can go back there", () => {
    assert.match(room([msg(2, "yes", { threadRoot: T })]), new RegExp(`reply in \`${T}\``));
  });
});

describe("what comes back", () => {
  test("only the owner, as a person", () => {
    assert.ok(mayPost({ id: 1, author_association: "OWNER", user: { type: "User" } }));
    for (const c of [{ author_association: "COLLABORATOR", user: { type: "User" } }, { author_association: "OWNER", user: { type: "Bot" } }, { author_association: "NONE", user: { type: "User" } }, {}]) assert.equal(mayPost({ id: 1, ...c }), false);
  });
  test("a post is read exactly; a comment is left alone; a broken one says what is wrong", () => {
    assert.deepEqual(parseRoomPost(`harbor-post\r\nthread: ${T}\r\nto: Grok\r\n\r\nline 1\r\n\r\nline 2`), { thread: T, to: "Grok", text: "line 1\n\nline 2" });
    assert.deepEqual(parseRoomPost("harbor-post\nthread: new\n\nhi"), { thread: null, to: null, text: "hi" });
    assert.equal(parseRoomPost("just a note about harbor-post"), null);
    for (const [body, why] of [["harbor-post\n\nhi", /which thread/], ["harbor-post\nthread: new\nhi there", /not thread/], ["harbor-post\nthread: new\n\n", /empty/], ["harbor-post\nthread: ../x\n\nhi", /id/]] as const) assert.throws(() => parseRoomPost(body), why);
  });
  test("a name means one agent, never a person and never a guess", () => {
    assert.equal(roomTarget(members, "grok").id, "g");
    assert.equal(roomTarget(members, "gemini agent").id, "m");
    assert.throws(() => roomTarget(members, "Gemini"), /fits 2/);
    assert.throws(() => roomTarget(members, "Connor"), /no agent/);
    assert.throws(() => roomTarget(members, " "), /no agent/);
  });
});

function brain(o: { isPrivate?: boolean; closed?: boolean; personal?: boolean } = {}) {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, any>();
  let alarm: number | null = null;
  const sql = { exec: (q: string, ...b: unknown[]) => { const rows = db.prepare(q).all(...(b as never[])) as Record<string, unknown>[]; return { toArray: () => rows, one: () => rows[0]! }; } };
  const storage = { sql, list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => kv.delete(k), getAlarm: async () => alarm, setAlarm: async (t: number) => void (alarm = t) };
  const env = { HUB_AGENT_KEY_CLAUDE: "claude-key", AGENT_ORG: "o", AGENT_KEY: "lld-key", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", APEX_DOMAIN: "x.test", ROOM_GH_REPO: "o/private" };
  const b = new (IntakeBrain as unknown as new (c: unknown, e: unknown) => Record<string, any>)({ storage, blockConcurrencyWhile: (f: () => unknown) => f() }, env);
  const posts: { path: string; body: any; key?: string }[] = [], writes: [string, string, any][] = [], reads: [string, string | undefined][] = [];
  const comments: any[] = [];
  b.harbor = async (m: string, p: string, body?: any, key?: string) => {
    if (m === "POST") { posts.push({ path: p, body, key }); return { message: { id: "NEW" }, invocations: [] }; }
    reads.push([p, key]);
    if (p === "/v1/spaces") return { spaces: [{ id: "team", name: "team", kind: "public" }] };
    if (p === "/v1/members") return { members: members.map((x) => ({ ...x, personal: !!o.personal })) };
    if (p.includes("/stream")) return { messages: [msg(1, "hello from Harbor")] };
    return {};
  };
  b.gh = async (m: string, p: string, body?: any) => {
    if (m !== "GET") { writes.push([m, p, body]); return { number: 7 }; }
    if (p === "/repos/o/private") return { private: o.isPrivate !== false };
    if (p.includes("/comments")) return comments;
    if (/\/issues\/7$/.test(p)) return { state: o.closed ? "closed" : "open" };
    return [];
  };
  b.statusLine = async () => "status";
  return { b, kv, posts, writes, reads, comments, env };
}
const owner = (id: number, body: string, more = {}) => ({ id, body, author_association: "OWNER", user: { type: "User" }, created_at: "2026-12-24T18:00:00Z", ...more });

describe("the room at work", () => {
  test("made once, then kept up to date, read through the Claude agent's own seat", async () => {
    const { b, writes, reads } = brain();
    await b.roomCopy();
    await b.roomCopy();
    assert.deepEqual(writes.map(([m, p]) => `${m} ${p}`), ["POST /repos/o/private/issues", "PATCH /repos/o/private/issues/7"]);
    assert.match(writes[1]![2].body, /hello from Harbor/);
    assert.deepEqual(reads.filter(([p]) => p.includes("/stream")).map(([, k]) => k), ["claude-key", "claude-key"]);
  });
  test("a public repo gets nothing, and a closed issue stops the copy", async () => {
    const open = brain({ isPrivate: false });
    await assert.rejects(open.b.roomCopy(), /not a private repo/);
    assert.equal(open.writes.length, 0);
    const shut = brain({ closed: true });
    shut.kv.set("room:issue", 7);
    await shut.b.roomCopy();
    assert.equal(shut.writes.length, 0);
    assert.match(await shut.b.roomLine(), /closed/);
  });
  test("the owner's comment is posted once, as the Claude agent, to the agent it names", async () => {
    const { b, kv, posts, comments } = brain();
    kv.set("room:issue", 7);
    comments.push(owner(1, `harbor-post\nthread: ${T}\nto: Grok\n\nplease look`), owner(2, "a plain note"), owner(3, "harbor-post\nthread: new\n\nbad", { author_association: "COLLABORATOR" }), owner(4, "harbor-post\nthread: new\n\nbot", { user: { type: "Bot" } }));
    assert.equal(await b.roomRead(), 1);
    assert.equal(await b.roomRead(), 0);
    assert.deepEqual(posts, [{ path: "/v1/spaces/team/messages", body: { body: "[@Chief of Staff - Grok](#member:g) please look", actingMode: "direct", threadRoot: T }, key: "claude-key" }]);
    assert.match(kv.get("room:notes")[0], /comment 1: posted to Chief of Staff - Grok/);
  });
  test("a post that can't work says why and isn't tried again; nothing posts while Harbor is paused", async () => {
    const { b, kv, posts, comments } = brain({ personal: true });
    kv.set("room:issue", 7);
    comments.push(owner(1, "harbor-post\nthread: new\nto: nobody\n\nhi"), owner(2, "harbor-post\nthread: new\nto: Grok\n\nhi"));
    await b.roomRead();
    assert.equal(posts.length, 0);
    assert.match(kv.get("room:notes").join("\n"), /no agent called "nobody"[\s\S]*set to Personal/);
    kv.set("paused", { by: "x", at: "" });
    comments.push(owner(3, "harbor-post\nthread: new\n\nhi"));
    assert.equal(await b.roomRead(), 0);
    kv.delete("paused");
    assert.equal(await b.roomRead(), 1, "it waited");
  });
  test("a burst is one copy, the copy never starts an intake run, and it is off without its repo", async () => {
    const { b, kv, writes, env } = brain();
    await b.roomKick(); await b.roomKick();
    assert.deepEqual(kv.get("jobs"), ["room"]);
    let ran = 0;
    b.run = async () => void ran++; b.stallSweep = async () => {};
    await b.alarm();
    assert.deepEqual([ran, writes.length], [0, 1]);
    env.ROOM_GH_REPO = "";
    await b.roomKick(); await b.roomCopy();
    assert.equal(await b.roomRead(), 0);
    assert.equal(writes.length, 1);
    assert.match(await b.roomLine(), /off/);
  });
  test("the timer in the Worker is the one that is deployed", () => {
    const cron = /ROOM_CRON = "([^"]+)"/.exec(readFileSync("src/worker.ts", "utf8"))![1]!;
    assert.ok(readFileSync("wrangler.toml", "utf8").split("\n").some((l) => l.startsWith("crons") && l.includes(`"${cron}"`)));
  });
});

test("a flood of short notes never pushes out or cuts a long answer, and nothing repeated is lost in silence", () => {
  const long = (i: number) => msg(i, `answer ${i} ` + "w".repeat(6000)), notes = Array.from({ length: 60 }, (_, i) => msg(100 + i, "📝 Hand-off brief: it has no done when."));
  const out = room([long(1), long(2), long(3), ...notes, ...Array.from({ length: 14 }, (_, i) => msg(200 + i, `short ${i}`))]);
  assert.equal(out.split("📝 Hand-off brief").length - 1, 1); assert.match(out, /said 60 times, shown once/);
  for (const i of [1, 2, 3]) assert.match(out, new RegExp(`answer ${i} w{6000}`));
  assert.doesNotMatch(out, /older messages are left out|more characters/);
  assert.match(room(Array.from({ length: 30 }, (_, i) => long(i))), /_\d+ older messages are left out\._/);
});
