// Runway 151, part 2: is the builder's box closed?
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readBox, boxText, worsened, weeklyBox, shown, type BoxMemory } from "../src/box-report.ts";
import { boxIntent } from "../src/agent.ts";

const REAL = readFileSync(new URL("../.github/workflows/claude.yml", import.meta.url), "utf8");
const wf = (extra = "", job = "    runs-on: ubuntu-latest\n    timeout-minutes: 30\n    permissions:\n      contents: read\n") =>
  `name: x\non: push\njobs:\n  b:\n${job}${extra}    steps:\n      - uses: actions/checkout@v4\n`;
const line = (t: string | null, key: string) => readBox(t).lines.find((l) => l.key === key);

test("a workflow that can't be read says so and is not closed", () => {
  for (const t of [null, undefined, "{{{ not yaml", "\t\t:::", "a".repeat(300_000), "x\u0000y"]) {
    const r = readBox(t as never);
    assert.equal(r.status, "could_not_read");
    assert.equal(r.lines.length, 0);
    assert.ok(!/: closed/.test(boxText(r)));
    assert.match(boxText(r), /Could not read/);
  }
});

test("empty is nothing found, not could-not-read and not closed", () => {
  const r = readBox("  \n\n");
  assert.equal(r.status, "nothing_found");
  assert.match(boxText(r), /Nothing found/);
  assert.ok(!/: closed/.test(boxText(r)));
});

test("a tight file is closed on keys, writes, time and fresh; network is open", () => {
  assert.equal(line(wf(), "keys")?.state, "closed");
  assert.equal(line(wf(), "writes")?.state, "closed");
  assert.equal(line(wf(), "time limit")?.state, "closed");
  assert.equal(line(wf(), "fresh each time")?.state, "closed");
  assert.equal(line(wf(), "network")?.state, "open");
});

test("the real builder file: writes open, network a rule only, secrets named only", () => {
  const r = readBox(REAL);
  assert.equal(r.status, "read");
  assert.equal(r.lines.find((l) => l.key === "writes")?.state, "open");
  assert.equal(r.lines.find((l) => l.key === "network")?.state, "a rule only");
  assert.ok(r.secrets.includes("CLAUDE_CODE_OAUTH_TOKEN"));
  assert.match(boxText(r), /Linux, not on a Mac/);
});

test("missing permissions is not on record, never closed", () => {
  const t = "jobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - run: x\n";
  assert.equal(line(t, "writes")?.state, "not on record");
  assert.match(line(t, "not on record")!.detail, /writes/);
});

test("time limit edges: 359 closed, 360 open, 361 a rule only, 0 a rule only, expression could not read, missing open", () => {
  const at = (v: string) => line(wf("", `    runs-on: ubuntu-latest\n    timeout-minutes: ${v}\n    permissions:\n      contents: read\n`), "time limit")?.state;
  assert.equal(at("359"), "closed");
  assert.equal(at("360"), "open");
  assert.equal(at("361"), "a rule only");
  assert.equal(at("0"), "a rule only");
  assert.equal(at("${{ vars.T }}"), "could not read");
  assert.equal(line(wf("", "    runs-on: ubuntu-latest\n    permissions: read-all\n"), "time limit")?.state, "open");
});

test("a Mac runner says network limits don't apply there; an egress block on Mac is a rule only", () => {
  const mac = wf("      - uses: step-security/harden-runner@v2\n        with:\n          egress-policy: block\n".replace(/^/, ""), "    runs-on: macos-latest\n    timeout-minutes: 5\n    permissions: {}\n");
  assert.equal(line(mac, "network")?.state, "a rule only");
  assert.match(line(mac, "network")!.detail, /not on a Mac/);
  const lin = wf("", "    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    permissions: {}\n") + "      - with:\n          egress-policy: block\n";
  assert.equal(line(lin, "network")?.state, "closed");
});

test("self-hosted is not fresh; an expression runner is not on record", () => {
  assert.equal(line(wf("", "    runs-on: [self-hosted, linux]\n    timeout-minutes: 5\n    permissions: {}\n"), "fresh each time")?.state, "open");
  assert.equal(line(wf("", "    runs-on: ${{ matrix.os }}\n    timeout-minutes: 5\n    permissions: {}\n"), "fresh each time")?.state, "not on record");
});

test("a secret is named once, by name; its value is never printed", () => {
  const fake = ["ghp", "B".repeat(30)].join("_");
  const t = wf(`    env:\n      API_KEY: ${fake}\n      X: \${{ secrets.NEW_THING }}\n      Y: \${{ secrets['odd \`name\`@x'] }}\n`);
  const r = readBox(t);
  const out = boxText(r);
  assert.ok(!out.includes(fake));
  assert.equal(out.match(/NEW_THING/g)?.length, 1);
  assert.equal(r.lines.find((l) => l.key === "keys")?.state, "open");
  assert.ok(!out.includes("`") && !out.includes("@x"));
});

test("odd YAML never throws", () => {
  for (const t of ["jobs:\n  a: [\n    runs-on:", "jobs:\npermissions:\n  - - - \n", "jobs:\n  x:\n    runs-on:\n    timeout-minutes:\n    permissions: ${{ x }}\n", "jobs:\n\t\truns-on: \u202e", "jobs: &a\n  steps: *a\nsecrets: inherit"]) {
    assert.doesNotThrow(() => boxText(readBox(t)));
  }
});

test("weekly: first look is silent, the same answer twice is silent, a worse answer speaks once", () => {
  const good = readBox(wf());
  const a = worsened(null, good);
  assert.deepEqual(a.said, []);
  assert.deepEqual(worsened(a.next, good).said, []);
  const worse = readBox(wf("", "    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n")); // lost its time limit
  const w = worsened(a.next, worse);
  assert.equal(w.said.length, 1);
  assert.match(w.said[0]!, /time limit: closed → open/);
  assert.deepEqual(worsened(w.next, worse).said, []);
  assert.deepEqual(worsened(w.next, good).said, []); // better is silent
});

test("weekly: a new secret is named once; unreadable is said once and not turned into closed", () => {
  const base = worsened(null, readBox(wf())).next;
  const withNew = readBox(wf("    env:\n      A: ${{ secrets.BRAND_NEW }}\n"));
  const s = worsened(base, withNew);
  assert.ok(s.said.some((x) => x.includes("BRAND_NEW")));
  assert.deepEqual(worsened(s.next, withNew).said, []);
  const bad = worsened(base, readBox(null));
  assert.equal(bad.said.length, 1);
  assert.deepEqual(worsened(bad.next, readBox(null)).said, []);
  assert.deepEqual(bad.next!.rows, base!.rows); // the last good answer is kept
});

test("weeklyBox: two at once tell once; a throwing fetch, store or tell never throws; a restart between tell and store tells again, not never", async () => {
  let mem: BoxMemory | null = worsened(null, readBox(wf())).next;
  const told: string[][] = [];
  const store = { get: async () => mem, put: async (m: BoxMemory) => { mem = m; } };
  const worseText = wf("", "    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n");
  await Promise.all([1, 2].map(() => weeklyBox(async () => worseText, store, async (l) => { told.push(l); })));
  assert.equal(told.length, 1);
  await assert.doesNotReject(weeklyBox(async () => { throw new Error("x"); }, store, async () => { throw new Error("y"); }));
  await assert.doesNotReject(weeklyBox(async () => wf(), { get: async () => { throw new Error("g"); }, put: async () => { throw new Error("p"); } }, async () => { throw new Error("t"); }));
  mem = worsened(null, readBox(wf())).next;
  await weeklyBox(async () => worseText, { get: store.get, put: async () => { throw new Error("restart"); } }, async (l) => { told.push(l); });
  const again: string[][] = [];
  await weeklyBox(async () => worseText, store, async (l) => { again.push(l); });
  assert.equal(again.length, 1);
});

test("a name with odd characters is made safe", () => {
  assert.ok(!/[`@\n]/.test(shown("a`b@c\nd\u202e")));
  assert.equal(shown(""), "(blank)");
});

test("the command words", () => {
  assert.equal(boxIntent("@LLD Agent check the box", "LLD Agent"), true);
  assert.equal(boxIntent("check the box please", ""), false);
  assert.equal(boxIntent("check the boxes", ""), false);
});
