import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";
import { answerWhere, askDelivery, checkWords, claimReply, hearClaim, honestPull, HOUR_MS, MAX_LINES, onlyRef, proven, readout, readoutItems, refsIn, REPLIES_PER_HOUR, type ClaimIO, type PullFacts } from "../src/delivery-words.ts";

const A = "a".repeat(40), B = "b".repeat(40), r = (kind: string, commit = A, at = 1) => ({ kind, commit, at });

test("the highest proven state, and an older commit proves nothing about the new one", () => {
  assert.equal(proven([r("tested here"), r("checks green")], A).state, "checks green");
  const p = proven([r("tested here", B), r("checks green", B)], A);
  assert.equal(p.state, "tested here");
  assert.match(p.ignored.join(), /another commit/);
  assert.equal(proven([r("checks green", A.slice(0, 7))], A).state, "checks green");
});
test("never above a gap, and the gap is named", () => {
  const p = proven([r("checks green"), r("deployed")], A);
  assert.deepEqual([p.state, p.gap], ["checks green", "merged"]);
  assert.equal(proven([r("checks green"), r("merged")], A).gap, null);
});
test("no receipt, no list and a receipt with no proof are different answers", () => {
  assert.equal(proven([]).status, "not on record");
  assert.equal(proven(null).status, "could not read");
  assert.equal(proven([{ kind: "merged", at: 1 }]).status, "not on record");
  assert.equal(proven([{ kind: "merged", commit: A, at: NaN }]).status, "not on record");
});
test("claims past the proof are found; plans, denials, quotes and code are not claims", () => {
  assert.deepEqual(checkWords("Shipped and it works.", "merged").claims.map((c) => c.word), ["shipped", "works"]);
  assert.equal(checkWords("Shipped.", "merged").honest, "merged, not deployed yet");
  for (const t of ["It is not merged yet.", "It will be live tonight.", "Once it's deployed, look.", "It isn't done.", "He said \"it's done\".", "> done", "`done` is a word", "```\nmerged\n```", "abandoned", "Ready to be merged."]) assert.equal(checkWords(t, "checks green").claims.length, 0, t);
  assert.equal(checkWords("Not deployed. It works now.", "merged").claims.length, 1);
  assert.equal(checkWords("Merged.", "merged").claims.length, 0);
  assert.equal(checkWords("Merged.", null).honest, "nothing is on record yet");
  assert.equal(checkWords(5, "merged").status, "could not read");
});
test("the read-out fits a phone, hides private titles and never calls an open pull request merged", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ title: `Thing ${i}`, receipts: [r("checks green")], next: "look" }));
  assert.ok(readout(many).split("\n").length <= MAX_LINES);
  assert.match(readout(many), /Made today \(30\)/);
  const p = readout([{ title: "SECRET", private: true, receipts: [r("merged")], side: "blocked", why: "SECRET", next: "SECRET" }]);
  assert.ok(!p.includes("SECRET"));
  assert.match(readout([{ title: "PR", receipts: [r("checks green")] }]), /not merged yet/);
  assert.equal(readout("x"), "Could not read the list.");
});

// ── part 2 ──
const T0 = Date.parse("2026-12-31T12:00:00Z");
const pull = (o: Partial<PullFacts> = {}): PullFacts => ({ repo: "o/harbor-edge", number: 12, url: "https://github.com/o/harbor-edge/pull/12", state: "open", head: A, mergedAt: null, private: false, checks: "green", liveAt: null, ...o });
function world(o: { facts?: PullFacts | "not found" | null | Error; priv?: boolean | Error; agent?: boolean; now?: () => number; repo?: string | null } = {}) {
  const db = new DatabaseSync(":memory:"), posts: string[] = [], calls = { facts: 0 };
  const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) as Record<string, unknown>[] }; st.run(...(a as never[])); return { toArray: () => [] }; } };
  const io: ClaimIO = { now: o.now ?? (() => T0), sql, isMe: async (id) => id === "me", isAgent: async () => o.agent ?? true,
    isPrivate: async () => { if (o.priv instanceof Error) throw o.priv; return o.priv ?? false; }, repoOf: async () => (o.repo === undefined ? "o/harbor-edge" : o.repo),
    facts: async () => { calls.facts++; if (o.facts instanceof Error) throw o.facts; return o.facts === undefined ? pull() : o.facts; }, post: async (_s, _r, b) => void posts.push(b) };
  return { io, posts, calls, db };
}
const msg = (body: string, id = "m1", space = "s1") => ({ messageId: id, authorId: "a1", body, spaceId: space, threadRootId: "t1" });

test("a claim on an open pull request gets the honest words, once, also when the event comes twice", async () => {
  const w = world();
  assert.equal(await hearClaim(w.io, msg("Merged #12, all done.")), "replied");
  assert.deepEqual(w.posts, ["#12: checks green, not merged yet."]);
  assert.equal(await hearClaim(w.io, msg("Merged #12, all done.")), "already answered");
  const both = world();
  await Promise.all([hearClaim(both.io, msg("merged #12")), hearClaim(both.io, msg("merged #12"))]);
  assert.equal(both.posts.length, 1);
});
test("no reply for plans, true words, quotes, several numbers, a person, a private Space or nothing said", async () => {
  for (const [body, why] of [["#12 will be merged tomorrow", "no claim"], ["Opened the pull request #12.", "no claim"], ["Done: opened PR #12", "nothing to correct"], ["#12 merged and #13 too", "no single number"], ["> #12 merged", "has a quote"], ["He said \"#12 merged\"", "has a quote"], ["", "no single number"], ["merged", "no single number"]] as const) {
    const w = world(); assert.equal(await hearClaim(w.io, msg(body)), why, body); assert.equal(w.posts.length, 0, body);
  }
  assert.equal(await hearClaim(world({ agent: false }).io, msg("merged #12")), "not an agent");
  assert.equal(await hearClaim(world({ priv: true }).io, msg("merged #12")), "private space");
  const own = world(); assert.equal(await hearClaim(own.io, { ...msg("merged #12"), authorId: "me" }), "not an agent");
  assert.equal(await hearClaim(world({ facts: pull({ private: true }) }).io, msg("merged #12")), "private repo");
});
test("when Harbor cannot tell, nobody is told: GitHub down, a Space it cannot place, an unknown repo, a missing pull request", async () => {
  for (const o of [{ facts: null }, { facts: new Error("down") }, { priv: new Error("no spaces") }, { repo: null }, { facts: "not found" as const }]) {
    const w = world(o); await hearClaim(w.io, msg("merged #12")); assert.equal(w.posts.length, 0, JSON.stringify(o));
  }
});
test("a deploy older than the merge is not 'deployed'; no deploy record says so, and never 'not merged'", () => {
  const merged = pull({ state: "merged", mergedAt: T0, checks: "none" });
  assert.equal(claimReply("Deployed #12", { ...merged, liveAt: T0 - 1 }), "#12: merged, not deployed yet.");
  assert.equal(claimReply("Deployed #12", { ...merged, liveAt: T0 }), "#12: merged, not deployed yet."); // at the edge: not later than the merge
  assert.equal(claimReply("Deployed #12", { ...merged, liveAt: T0 + 1 }), null);
  assert.equal(claimReply("Deployed #12", { ...merged, liveAt: null }), "#12: merged; the deploy is not on record.");
  assert.ok(!honestPull({ ...merged, liveAt: null }).includes("not merged"));
  assert.equal(claimReply("it works #12", { ...merged, liveAt: T0 + 1 }), "#12: deployed, nobody has seen it work yet.");
  assert.equal(claimReply("merged #12", pull({ state: "closed" })), "#12: closed without merging.");
  assert.equal(honestPull(pull({ checks: "unread" })), "open, not merged yet; the checks could not be read");
  assert.equal(proven([{ kind: "merged", commit: A, at: 1 }], A).state, "merged"); // part 1 fixed: a merge is not hidden by unseen checks
});
test("numbers and names: links, repo names, odd characters, addresses with a #", () => {
  assert.deepEqual(refsIn("see https://github.com/Acme/web-app/pull/12 and https://x.dev/a#99"), [{ repo: "Acme/web-app", number: 12 }]);
  assert.deepEqual(onlyRef("PR #12 merged"), { number: 12 });
  assert.deepEqual(onlyRef("harbor-edge#12"), { repo: "harbor-edge", number: 12 });
  assert.equal(onlyRef("#12 and #13"), null);
  assert.equal(onlyRef("#12 and #12")?.number, 12);
  assert.equal(onlyRef("no number"), null);
  assert.equal(refsIn(null).length, 0);
  assert.deepEqual(refsIn("&#39; ünï#7 #٣"), [{ number: 7 }]);
  assert.equal(refsIn("&#39;").length, 0);
});
test("the ask words: where is #N (with a repo name), readout, and what is not an ask", () => {
  assert.deepEqual(askDelivery("where is #12"), { kind: "where", number: 12 });
  assert.deepEqual(askDelivery("Where is harbor-edge #12?"), { kind: "where", repo: "harbor-edge", number: 12 });
  assert.deepEqual(askDelivery("where is #12 in harbor-edge"), { kind: "where", repo: "harbor-edge", number: 12 });
  assert.deepEqual(askDelivery("where is https://github.com/o/r/pull/7"), { kind: "where", repo: "o/r", number: 7 });
  assert.deepEqual(askDelivery("readout"), { kind: "readout" });
  for (const t of ["where is H-7K2Q9F", "where is #12 and #13", "where is the plan", "readout please now", "", 7]) assert.equal(askDelivery(t), null, String(t));
});
test("where is: a state with its links; not on record, could not read and not found stay apart", async () => {
  const io = (facts: PullFacts | "not found" | null | Error, repo: string | null = "o/harbor-edge") => ({ repoOf: async () => repo, facts: async () => { if (facts instanceof Error) throw facts; return facts; } });
  const ok = await answerWhere(io(pull()), { number: 12 });
  assert.match(ok, /^#12 \(harbor-edge\): checks green, not merged yet\.\nhttps:\/\/github\.com\/o\/harbor-edge\/pull\/12 · commit https:\/\/github\.com\/o\/harbor-edge\/commit\/a{40}$/);
  assert.match(await answerWhere(io("not found"), { number: 12 }), /not on record\.$/);
  assert.match(await answerWhere(io(null), { number: 12 }), /Could not read #12.*not the same as not on record/);
  assert.match(await answerWhere(io(new Error("x")), { number: 12 }), /Could not read #12/);
  assert.match(await answerWhere(io(pull(), null), { repo: "nope", number: 12 }), /don't read a repo called nope/);
  assert.match(await answerWhere(io(pull({ private: true })), { number: 12 }), /private repo/);
});
test("at most six replies an hour in one Space, counted by the clock, and a restart forgets nothing", async () => {
  let now = T0;
  const w = world({ now: () => now });
  for (let i = 0; i < REPLIES_PER_HOUR; i++) assert.equal(await hearClaim(w.io, msg("merged #12", `m${i}`)), "replied");
  assert.equal(await hearClaim(w.io, msg("merged #12", "m6")), "hourly limit");
  assert.equal(await hearClaim(w.io, msg("merged #12", "x", "s2")), "replied"); // another Space has its own six
  now = T0 + HOUR_MS - 1; assert.equal(await hearClaim(w.io, msg("merged #12", "m7")), "hourly limit");
  now = T0 + HOUR_MS; assert.equal(await hearClaim(w.io, msg("merged #12", "m8")), "replied"); // the first six are exactly an hour old
  // a new process on the same storage: the same message is still answered once
  assert.equal(await hearClaim(w.io, msg("merged #12", "m8")), "already answered");
  assert.equal(await hearClaim(world({ now: () => NaN }).io, msg("merged #12")), "no clock");
});
test("a failing table, post or lookup never throws into the message beside it", async () => {
  const w = world(); w.io.post = async () => { throw new Error("post down"); };
  assert.equal(await hearClaim(w.io, msg("merged #12")), "failed quietly");
  const bad = world(); bad.io.sql = { exec: () => { throw new Error("no table"); } };
  assert.equal(await hearClaim(bad.io, msg("merged #12")), "failed quietly");
  assert.equal(await hearClaim(world().io, null as never), "unreadable");
});
test("today's read-out comes from Harbor's own pull records, private cards without a title", () => {
  const row = (o = {}) => ({ repo: "o/harbor-edge", pr: 12, url: "https://github.com/o/harbor-edge/pull/12", state: "open", checks: `${A}:success`, head: A, updatedAt: T0 - 1000, title: "Say what is true", ...o });
  const out = readout(readoutItems([row(), row({ pr: 13, checks: `${A}:failure`, title: "Red one" }), row({ pr: 14, state: "merged", checks: "" }), row({ pr: 15, state: "closed" }), row({ pr: 16, private: true, title: "SECRET" })], T0)!);
  assert.match(out, /Made today \(3\)/); assert.match(out, /harbor-edge#12 Say what is true: checks green, not merged yet/);
  assert.match(out, /Stuck \(1\)[\s\S]*Red one: blocked \(checks failure\)/); assert.match(out, /harbor-edge#14.*merged, not deployed yet/);
  assert.ok(!out.includes("SECRET") && !out.includes("#15"));
  assert.equal(readoutItems("x", T0), null);
  assert.equal(readout(readoutItems([], T0)!), "Nothing on record.");
  assert.match(readout(readoutItems([row({ checks: `${B}:success` })], T0)!), /built, not tested yet|no proof/); // checks on another commit prove nothing
});
test("a throw in the new part does not stop the tape line beside it", async () => {
  let reached = false;
  const fake = { hearHandoffLine: async () => {}, noteAgentSpoke: async () => {}, hearAskReply: async () => {}, hearProgress: async () => {},
    delivery: async () => { throw new Error("boom"); }, me: async () => { reached = true; return "a1"; } };
  await (IntakeBrain.prototype.showTape as unknown as (this: unknown, r: unknown) => Promise<string>).call(fake, { messageId: "m", authorId: "a1", body: "x", spaceId: "s", threadRootId: "t" });
  assert.ok(reached);
  const src = (await import("node:fs")).readFileSync(new URL("../src/intake.ts", import.meta.url), "utf8");
  assert.match(src, /await this\.delivery\(\{ kind: "hear", reply \}\)\.catch/); // the call that makes the first half true
});
