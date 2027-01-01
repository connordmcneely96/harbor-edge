// Runway 283, part 1: which rules a machine checks, and what past mistakes say.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { answerKey, mistakes, ruleId, ruleTable, formatRuleTable, nextCheck, readRuleTable } from "../scripts/rule-table.mjs";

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
  const marked = out.split("\n").find((l) => l.startsWith("| r-") && l.includes(one));
  assert.match(marked, /\| code \| src\/check\.ts:1 \|/);
  assert.ok(marked.includes(ruleId(one)));
  const unmarked = out.split("\n").find((l) => l.startsWith("| r-") && l.includes(three));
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
  assert.equal(row.split(/(?<!\\)\|/).length, 9); // seven columns between eight bars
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

// Runway 283, part 2.
test("a mark in this repo that points at nothing fails, and names the rule", () => {
  const a = readRuleTable({ cwd: fileURLToPath(new URL("..", import.meta.url)) });
  assert.notEqual(a.status, "could_not_read", a.why ?? JSON.stringify(a.unreadable));
  assert.deepEqual(a.broken.map((b) => `${b.id} at ${b.file}:${b.line} ${b.reason}`), [], "a mark names a rule that AGENTS.md no longer has (reworded or removed); fix the id");
});

test("a rule removed from a copy of AGENTS.md: the mark is named, and a rule with no mark is not a failure", (t) => {
  const root = dir(t), kept = "Never commit secrets.", other = "Always keep each change small.";
  write(root, "AGENTS.md", `- ${kept}\n- ${other}\n`);
  write(root, "test/a.test.mjs", `// enforces: ${ruleId(kept)}\n`);
  let a = readRuleTable({ cwd: root });
  assert.equal(a.broken.length, 0);
  assert.equal(a.rows.find((r) => r.id === ruleId(other)).enforcedBy, "nothing");
  write(root, "AGENTS.md", `- ${other}\n`);
  a = readRuleTable({ cwd: root });
  assert.equal(a.broken.length, 1);
  assert.equal(a.broken[0].id, ruleId(kept));
  assert.equal(a.broken[0].file, "test/a.test.mjs");
});

test("a rule cut from a longer sentence shows the whole sentence; its id does not move", () => {
  const md = "- Tokens go in secrets; never put it in a file, an argument or chat. Other words follow.\n";
  const a = ruleTable(md, []);
  assert.equal(a.rows[0].text, "never put it in a file, an argument or chat.");
  assert.equal(a.rows[0].whole, "Tokens go in secrets; never put it in a file, an argument or chat.");
  assert.equal(a.rows[0].id, ruleId("never put it in a file, an argument or chat."));
  assert.match(formatRuleTable(a), /Tokens go in secrets; never put it in a file/);
});

test("rules only words keep are listed first, with the one to turn into a check next", () => {
  const a = ruleTable("- Never commit secrets.\n- Don't write `.catch(() => [])` around a look-up.\n- Never upload a copy.\n", [{ id: ruleId("Never upload a copy."), file: "test/x.test.mjs", line: 1, kind: "test" }]);
  const out = formatRuleTable(a);
  assert.ok(out.indexOf("Only words keep these (2)") < out.indexOf("| Rule id |"));
  assert.equal(nextCheck(a.rows).id, ruleId("Don't write `.catch(() => [])` around a look-up."));
  assert.doesNotMatch(out.slice(0, out.indexOf("## All rules")), /Never upload a copy/);
  assert.equal(nextCheck([]), null);
  assert.equal(nextCheck(null), null);
  assert.match(formatRuleTable(ruleTable("- Never upload a copy.\n", [{ id: ruleId("Never upload a copy."), file: "src/a.ts", line: 1, kind: "code" }])), /Every rule found has a mark/);
});
