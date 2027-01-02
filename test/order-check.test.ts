// Runway 188, part 2: the order check. A fake GitHub and a fake store; no network, no clock.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { checkFaults, checkPull, checkReady, isLegacy, missingParts, overlap, parseOrder, retryHeld, sameFault, strayFiles, type OrderIO, type Try } from "../src/order-check.ts";

const ORDER = (o: { goal?: string; may?: string; mayNot?: string; proof?: string; dep?: string } = {}) => [
  o.goal ?? "**Goal:** Check the order.",
  o.dep ?? "Depends on: none",
  "## Files you may touch",
  o.may ?? "`src/order-check.ts` (new), `src/intake.ts`, `setup.sh` (copies only)",
  "## Files you may not touch",
  o.mayNot ?? "`.github/`, secrets",
  "## What to build",
  "stuff",
  "## Proof",
  o.proof ?? "An order with no proof is refused.",
  "## Checks",
  "- run tests",
].join("\n").replace(/^## Files you may touch\n$/m, "");

type Iss = { number: number; body: string; labels: string[]; state?: string; pull_request?: unknown };
function world(issues: Iss[], opts: { down?: boolean; files?: Record<number, string[]> } = {}) {
  const store = new Map<string, unknown>(), calls: string[] = [], comments: Array<[number, string]> = [];
  const io: OrderIO & { calls: string[]; comments: Array<[number, string]>; store: Map<string, unknown>; issues: Iss[]; tries: (r: string, n: number) => Try[] } = {
    calls, comments, store, issues, tries: () => [],
    async gh(method, path, body) {
      calls.push(`${method} ${path}`);
      if (opts.down) throw new Error("down");
      let m;
      if (method === "GET" && (m = /issues\/(\d+)$/.exec(path))) { const i = issues.find((x) => x.number === Number(m![1])); if (!i) throw new Error("404"); return { ...i, labels: i.labels.map((name) => ({ name })) }; }
      if (method === "GET" && (m = /issues\?state=open&labels=train,(\w+)/.exec(path))) return issues.filter((i) => i.labels.includes("train") && i.labels.includes(m![1]!) && (i.state ?? "open") === "open").map((i) => ({ ...i, labels: i.labels.map((name) => ({ name })) }));
      if (method === "GET" && (m = /pulls\/(\d+)\/files/.exec(path))) return (opts.files?.[Number(m[1])] ?? []).map((filename) => ({ filename }));
      if (method === "POST" && (m = /issues\/(\d+)\/comments/.exec(path))) { comments.push([Number(m[1]), (body as { body: string }).body]); return {}; }
      if (method === "POST" && (m = /issues\/(\d+)\/labels/.exec(path))) { issues.find((i) => i.number === Number(m![1]))!.labels.push(...(body as { labels: string[] }).labels); return {}; }
      if (method === "DELETE" && (m = /issues\/(\d+)\/labels\/(\w+)/.exec(path))) { const i = issues.find((x) => x.number === Number(m![1]))!; i.labels = i.labels.filter((l) => l !== m![2]); return {}; }
      return {};
    },
    async get(k) { return store.get(k); }, async put(k, v) { store.set(k, v); }, async del(k) { store.delete(k); },
  };
  return io;
}
const R = "o/r";
const order = (number: number, o: Parameters<typeof ORDER>[0] = {}, labels = ["train", "ready"]): Iss => ({ number, body: ORDER(o), labels });

describe("reading an order", () => {
  test("a full order has every part", () => {
    const p = parseOrder(ORDER());
    assert.deepEqual(missingParts(p), []);
    assert.deepEqual(p.may, [{ path: "src/order-check.ts", isNew: true }, { path: "src/intake.ts", isNew: false }, { path: "setup.sh", isNew: false }]);
    assert.deepEqual(p.depends, []);
  });
  test("what is missing is named; empty, odd and partial input never throws", () => {
    assert.equal(missingParts(parseOrder("**Goal:** x\n## Proof\nsome")).length, 3);
    assert.equal(missingParts(parseOrder(ORDER({ proof: " " }).replace(/## Proof[\s\S]*## Checks/, "## Checks"))).length, 1);
    for (const v of [undefined, null, 5, "", "\u0000‮`", "## Proof\n"]) assert.ok(Array.isArray(missingParts(parseOrder(v))));
    assert.match(missingParts(parseOrder(ORDER({ dep: "Depends on: soon" }))).join(), /`none` or issue numbers/);
    assert.deepEqual(parseOrder(ORDER({ dep: "Depends on: #3, #9" })).depends, [3, 9]);
  });
  test("an older order with no parts is legacy; a card issue too", () => {
    assert.equal(isLegacy(parseOrder("# GOAL — Something\n\n## Task\nDo it\n\n## Required evidence\n- [ ] tests")), true);
    assert.equal(isLegacy(parseOrder(ORDER())), false);
  });
});

describe("overlap and stray files", () => {
  test("a shared file is found; a shared new file is 'both make'; folders cover", () => {
    const a = parseOrder(ORDER({ may: "`src/intake.ts`, `src/x.ts` (new)" })).may!, b = parseOrder(ORDER({ may: "`src/intake.ts`, `src/x.ts` (new), `y.ts`" })).may!;
    assert.deepEqual(overlap(a, b), { shared: ["src/intake.ts", "src/x.ts"], bothMake: ["src/x.ts"] });
    assert.deepEqual(overlap(a, [{ path: "docs/", isNew: false }]), { shared: [], bothMake: [] });
    assert.deepEqual(overlap([{ path: "src/", isNew: false }], b).shared, ["src/intake.ts", "src/x.ts"]);
  });
  test("stray: setup.sh and listed new files are fine; no list is null, not []", () => {
    const l = parseOrder(ORDER()).may;
    assert.deepEqual(strayFiles(l, ["src/intake.ts", "setup.sh", "src/order-check.ts"]), []);
    assert.deepEqual(strayFiles(l, ["src/other.ts", "./src/other.ts", "src/é ü.ts"]), ["src/other.ts", "src/é ü.ts"]);
    assert.equal(strayFiles(null, ["a"]), null);
    assert.equal(strayFiles([], ["a"]), null);
  });
});

describe("before a build starts", () => {
  test("no proof: refused with one comment, ready comes off; with proof added it starts", async () => {
    const bad = order(10); bad.body = bad.body.replace(/## Proof[\s\S]*## Checks/, "## Checks");
    const io = world([bad]);
    assert.equal(await checkReady(io, R, 10), "refused");
    assert.equal(io.comments.length, 1);
    assert.match(io.comments[0]![1], /a proof/);
    assert.ok(!bad.labels.includes("ready"));
    assert.equal(await checkReady(io, R, 10), "refused"); // the same words once
    assert.equal(io.comments.length, 1);
    bad.body = ORDER();
    assert.deepEqual(await retryHeld(io, R), ["#10: go"]);
    assert.ok(bad.labels.includes("ready"), "ready is put back only because this check took it off");
    assert.equal(io.comments.length, 1);
  });
  test("a real older order with no parts still starts, and is left alone", async () => {
    const old: Iss = { number: 11, body: "# GOAL — old\n\n## Task\nDo it\n\n## Acceptance criteria\n- [ ] x", labels: ["train", "ready"] };
    const io = world([old]);
    assert.equal(await checkReady(io, R, 11), "legacy");
    assert.deepEqual([io.comments.length, old.labels.includes("ready")], [0, true]);
  });
  test("an empty body is refused, not treated as old", async () => {
    const e: Iss = { number: 12, body: "", labels: ["train", "ready"] };
    assert.equal(await checkReady(world([e]), R, 12), "refused");
  });
  test("not a train issue: ignored", async () => {
    assert.equal(await checkReady(world([{ number: 1, body: "x", labels: ["ready"] }]), R, 1), "not a train order");
  });
  test("same file: the newer is told and not stopped; the older hears nothing", async () => {
    const may = "`src/intake.ts`, `src/a.ts` (new)", a = order(20, { may }, ["train", "building"]), b = order(21, { may: "`src/intake.ts`, `src/b.ts` (new)" });
    const io = world([a, b]);
    assert.equal(await checkReady(io, R, 21), "go");
    assert.match(io.comments[0]![1], /#20 is also running and wants `src\/intake\.ts`/);
    assert.ok(b.labels.includes("ready"));
    io.comments.length = 0;
    assert.equal(await checkReady(io, R, 20), "go");
    assert.equal(io.comments.length, 0);
  });
  test("two orders that make one new file: the second waits, then starts when the first is closed", async () => {
    const a = order(30, { may: "`src/n.ts` (new), `src/intake.ts`" }), b = order(31, { may: "`src/n.ts` (new)" });
    const io = world([a, b]);
    assert.equal(await checkReady(io, R, 30), "go");
    assert.equal(await checkReady(io, R, 31), "waits");
    assert.match(io.comments.at(-1)![1], /#30 makes the same new file/);
    assert.ok(!b.labels.includes("ready"));
    assert.deepEqual(await retryHeld(io, R), ["#31: waits"]);
    a.labels = ["train"]; (a as Iss).state = "closed";
    assert.deepEqual(await retryHeld(io, R), ["#31: go"]);
    assert.ok(b.labels.includes("ready"));
  });
  test("GitHub down: nothing starts, 'could not read', tried again, nothing lost", async () => {
    const a = order(40);
    const down = world([a], { down: true });
    assert.equal(await checkReady(down, R, 40), "could not read");
    assert.deepEqual(down.store.get("ordercheck:pending:o/r"), [40]);
    const up = world([a]); up.store.set("ordercheck:pending:o/r", [40]); a.labels = ["train"];
    assert.deepEqual(await retryHeld(up, R), ["#40: go"]);
    assert.ok(a.labels.includes("ready"));
    assert.deepEqual(up.store.get("ordercheck:pending:o/r"), []);
  });
  test("a list of running orders that can't be read is 'could not read', not 'nothing else runs'", async () => {
    const a = order(41), io = world([a]);
    const was = io.gh; io.gh = async (m, p, b) => { if (/labels=train,building/.test(p)) throw new Error("x"); return was(m, p, b); };
    assert.equal(await checkReady(io, R, 41), "could not read");
  });
  test("two events at once say it once", async () => {
    const bad = order(50, { goal: "no goal here" }); bad.body = bad.body.replace(/\*\*Goal:\*\*/, "Goal");
    const io = world([bad]);
    const out = await Promise.all([checkReady(io, R, 50), checkReady(io, R, 50)]);
    assert.ok(out.includes("busy"));
    assert.equal(io.comments.length, 1);
  });
  test("a closed issue is dropped from the waiting list", async () => {
    const a = order(60); a.state = "closed";
    const io = world([a]); io.store.set("ordercheck:pending:o/r", [60]);
    assert.equal(await checkReady(io, R, 60), "closed");
    assert.deepEqual(io.store.get("ordercheck:pending:o/r"), []);
  });
});

describe("a pull request and the order's files", () => {
  test("one line with the files; nothing when all are listed; no list is not 'fine'", async () => {
    const io = world([order(70)], { files: { 5: ["src/intake.ts", "setup.sh", "src/new.ts"], 6: ["src/intake.ts"] } });
    assert.equal(await checkPull(io, R, { number: 5 }, 70), "told");
    assert.match(io.comments[0]![1], /`src\/new\.ts`/);
    assert.doesNotMatch(io.comments[0]![1], /intake\.ts/);
    assert.equal(await checkPull(io, R, { number: 6 }, 70), "fine");
    const old = world([{ number: 71, body: "# GOAL", labels: ["train"] }], { files: { 7: ["a"] } });
    assert.equal(await checkPull(old, R, { number: 7 }, 71), "no list on record");
    assert.equal(await checkPull(world([], { down: true }), R, { number: 8 }, 72), "could not read");
    assert.equal(await checkPull(io, R, { number: 9 }, 0), "no order");
  });
});

describe("two failed tries with one fault", () => {
  const t = (at: number, why: string, outcome = "failed", agent = "claude"): Try => ({ agent, at, outcome, why });
  test("same fault (numbers aside) is found; different, worked or private are not", () => {
    assert.ok(sameFault([t(2, "pull request 5 closed without merging"), t(1, "pull request 3 closed without merging")]));
    assert.equal(sameFault([t(2, "tests failed"), t(1, "builder stopped")]), null);
    assert.equal(sameFault([t(2, "tests failed"), t(1, "tests failed", "worked")]), null);
    assert.equal(sameFault([t(2, "details kept in its own thread"), t(1, "details kept in its own thread")]), null);
    assert.equal(sameFault([]), null);
  });
  test("a person is told once, with both tries named, and the order leaves the train", async () => {
    const a = order(80, {}, ["train", "ready", "building"]), io = world([a]);
    io.tries = () => [t(Date.parse("2027-01-01T10:00:00Z"), "tests failed"), t(Date.parse("2027-01-01T08:00:00Z"), "tests failed", "failed", "grok")];
    assert.equal(await checkFaults(io, R, 80), "a person");
    assert.match(io.comments[0]![1], /2027-01-01 10:00 UTC · claude · tests failed\n- 2027-01-01 08:00 UTC · grok/);
    assert.ok(a.labels.includes("needs-human") && !a.labels.includes("ready"));
    assert.equal(await checkFaults(io, R, 80), "already told");
    assert.equal(io.comments.length, 1);
  });
  test("a failed post is not 'told': it can be tried again", async () => {
    const a = order(81), io = world([a]); io.tries = () => [t(2, "x"), t(1, "x")];
    const was = io.gh; io.gh = async (m, p, b) => { if (m === "POST" && /comments/.test(p)) throw new Error("no"); return was(m, p, b); };
    assert.equal(await checkFaults(io, R, 81), "could not read");
    io.gh = was;
    assert.equal(await checkFaults(io, R, 81), "a person");
  });
});
