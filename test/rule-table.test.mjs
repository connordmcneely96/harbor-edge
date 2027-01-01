// Runway 283, part 1: which rules a machine checks, and what past mistakes say.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { answerKey, mistakes, ruleId, ruleTable, formatRuleTable } from "../scripts/rule-table.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/rule-table.mjs", import.meta.url));
const dir = (t) => { const d = mkdtempSync(join(tmpdir(), "rule-table-")); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const write = (root, file, text) => { const p = join(root, file); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, text, "utf8"); };
const run = (root, ...args) => execFileSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: "utf8" });

test("proof: a marked rule shows its file, an unmarked one says nothing, a broken mark points at nothing", (t) => {
  const root = dir(t);
  const one = "Never commit secrets.", two = "Always keep each change small.", three = "Always say what you did not check.", gone = ruleId("An old rule that is gone.");
  write(root, "AGENTS.md", `- ${one}\n- ${two}\n- ${three}\n`);
  write(root, "src/check.ts", `// enforces: ${ruleId(one)}\n`);
  write(root, "test/check.test.mjs", `/* enforces: ${ruleId(two)} */\n`);
  write(root, "src/not-a-mark.ts", `const s = "enforces: ${ruleId(two)}";\n`);
  write(root, ".github/workflows/check.yml", `# enforces: ${gone}\n`);
  const out = run(root);
  const marked = out.split("\n").find((l) => l.includes(one));
  assert.match(marked, /\| code \| src\/check\.ts:1 \|/);
  assert.ok(marked.includes(ruleId(one)));
  const unmarked = out.split("\n").find((l) => l.includes(three));
  assert.match(unmarked, /\| nothing \| nothing \|/);
  assert.doesNotMatch(out, /src\/not-a-mark\.ts/);
  assert.match(out, /points at nothing/);
  assert.match(out, new RegExp(`${gone}.*points at nothing`));
  assert.match(out, /\.github\/workflows\/check\.yml:1 points at nothing/);
});

test("a rule keeps a steady id; a reworded rule is changed, not a new one and a lost one", (t) => {
  const root = dir(t);
  assert.equal(ruleId("Never commit secrets."), ruleId("never   commit, SECRETS"));
  write(root, "AGENTS.md", "- Never merge without a green check.\n");
  run(root, "--out", "page.md");
  const before = readFileSync(join(root, "page.md"), "utf8");
  const oldId = ruleId("Never merge without a green check.");
  assert.match(before, new RegExp(oldId));
  write(root, "AGENTS.md", "- Never merge unless checks are green.\n");
  run(root, "--out", "page.md");
  const after = readFileSync(join(root, "page.md"), "utf8");
  assert.match(after, new RegExp(`changed from ${oldId}`));
  assert.equal(after.split("\n").filter((l) => l.startsWith("| r-")).length, 1);
  assert.doesNotMatch(after, /\| new \|/);
});

test("a page with a markdown pipe and odd characters stays one safe table row", () => {
  const a = ruleTable("- Never use `a|b` in a name ✅.\n", [{ id: ruleId("Never use `a|b` in a name ✅."), file: "src/a.ts", line: 2, kind: "code" }]);
  const out = formatRuleTable(a);
  const row = out.split("\n").find((l) => l.startsWith("| r-"));
  assert.ok(row && row.includes("a\\|b"));
  assert.equal(row.split(/(?<!\\)\|/).length, 8); // six columns between seven bars
});

test("unreadable is could not read, missing is nothing found, never the same", (t) => {
  const root = dir(t);
  assert.match(run(root), /nothing found/);
  write(root, "AGENTS.md", "- Never commit secrets.\n");
  write(root, "src/bad.ts", "// enforces: x\n");
  if (process.getuid?.() !== 0) { // root can read everything, so this part can only be shown as another user
    chmodSync(join(root, "src/bad.ts"), 0o000);
    const r = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: "utf8" });
    chmodSync(join(root, "src/bad.ts"), 0o644);
    assert.equal(r.status, 2);
    assert.match(r.stdout, /Could not read: src\/bad\.ts/);
    assert.doesNotMatch(r.stdout, /nothing found/);
  }
  rmSync(join(root, "AGENTS.md"));
  mkdirSync(join(root, "AGENTS.md")); // a folder in its place: there, and not readable
  const r2 = spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: "utf8" });
  assert.equal(r2.status, 2);
  assert.match(r2.stdout, /could not read: could not read AGENTS\.md/);
  assert.match(formatRuleTable(ruleTable(null)), /not on record/);
  assert.match(formatRuleTable(ruleTable("")), /nothing found/);
});

test("it changes no rule and deletes nothing", (t) => {
  const root = dir(t), text = "- Never commit secrets.\n- Always send team data only to no-training providers.\n";
  write(root, "AGENTS.md", text);
  run(root, "--out", "page.md");
  assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), text);
  assert.match(readFileSync(join(root, "page.md"), "utf8"), /Never commit secrets/);
  assert.match(readFileSync(join(root, "page.md"), "utf8"), /no-training providers/);
});

test("mistakes: seen once is not proposed, twice is; where and fix hierarchy are shown", () => {
  const once = mistakes([{ kind: "forgot embed", where: "src/a.ts" }]);
  assert.equal(once.status, "checked");
  assert.deepEqual(once.groups, []);
  const twice = mistakes([
    { kind: "forgot embed", where: "src/b.ts" },
    { kind: "forgot embed", where: "src/a.ts" },
    { kind: "forgot embed", where: "src/a.ts" },
    { kind: "odd kind | ✅", where: "x" },
  ]);
  assert.equal(twice.groups.length, 1);
  const g = twice.groups[0];
  assert.equal(g.kind, "forgot embed");
  assert.equal(g.count, 3);
  assert.deepEqual(g.where, ["src/a.ts", "src/b.ts"]);
  assert.equal(g.fixKind, "code");
  assert.match(g.fix, /change the code so it can't happen/);
  assert.deepEqual(g.tryNext, ["a type", "a lint rule or test whose message says what to do", "words"]);
});

test("mistakes: empty input, missing list, wrong fields and missing where stay apart", () => {
  assert.deepEqual(mistakes([]).status, "nothing_found");
  assert.deepEqual(mistakes(null).status, "not_on_record");
  assert.deepEqual(mistakes(undefined).status, "not_on_record");
  assert.equal(mistakes("no" ).status, "could_not_read");
  assert.equal(mistakes([{ where: "x" }] ).status, "could_not_read");
  assert.equal(mistakes([{ kind: "x", where: 3 }] ).status, "could_not_read");
  const twoNoWhere = mistakes([{ kind: "x" }, { kind: "x" }]);
  assert.equal(twoNoWhere.groups[0].whereStatus, "not_on_record");
  assert.deepEqual(twoNoWhere.groups[0].where, []);
});

test("answerKey: input, wrong, right, caught and shown failing, with three answers kept apart", () => {
  const out = answerKey([
    { kind: "k", input: "a", wrong: "b", right: "c", caught: true, shownFailing: true },
    { kind: "k", input: "d", wrong: "e", right: "f", caught: false, shownFailing: false },
    { kind: "k", input: "g", wrong: "h", right: "i", caught: null, shownFailing: null },
    { kind: "k", input: "j", wrong: "l", right: "m" },
  ]);
  assert.equal(out.status, "checked");
  assert.deepEqual(out.rows[0], { input: "a", wrong: "b", right: "c", caught: "yes", shownFailing: "yes" });
  assert.deepEqual(out.rows[1], { input: "d", wrong: "e", right: "f", caught: "no", shownFailing: "no" });
  assert.deepEqual(out.rows[2], { input: "g", wrong: "h", right: "i", caught: "not on record", shownFailing: "not on record" });
  assert.deepEqual(out.rows[3], { input: "j", wrong: "l", right: "m", caught: "not on record", shownFailing: "not on record" });
  assert.equal(answerKey([]).status, "nothing_found");
  assert.equal(answerKey(null).status, "not_on_record");
  assert.equal(answerKey([{ kind: "k", caught: "yes" }] ).status, "could_not_read");
});

test("mistakes with an empty kind or bad list do not throw or guess", () => {
  assert.equal(mistakes([{ kind: "  " }] ).status, "could_not_read");
  assert.equal(mistakes([null] ).status, "could_not_read");
});

test("a new rule close to an unchanged one is new; a removed rule is listed; a mark on old words names the new id", () => {
  const a = "Never merge without a green check.", b = "Never merge without a green check today.", c = "Keep secrets out of chat.";
  const close = ruleTable(`- ${b}\n- ${a}\n`, [], [{ id: ruleId(a), text: a }, { id: ruleId(c), text: c }]);
  assert.deepEqual(close.rows.map((r) => r.change), ["new", "same"]);
  assert.deepEqual(close.gone, [{ id: ruleId(c), text: c }]);
  assert.match(formatRuleTable(close), /no longer in AGENTS\.md:\n- `r-[0-9a-f]+` Keep secrets out of chat/);
  const reworded = ruleTable(`- ${b}\n`, [{ id: ruleId(a), file: "src/a.ts", line: 3 }], [{ id: ruleId(a), text: a }]);
  assert.deepEqual(reworded.gone, []);
  assert.match(formatRuleTable(reworded), new RegExp(`points at nothing: that rule was reworded and is now ${ruleId(b)}`));
});
