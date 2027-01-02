import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { accept, collect, filesOf, inTurn, MAX_FILE_BYTES, MODELS, plan, TRIAL, whyNotPath } from "../scripts/open-builder.mjs";

const order = (files = "`src/a.ts` (new), `test/a.test.ts` (new)") => `**Goal:** x\n\n## Files you may touch\n${files}\n\n## Files you may not touch\n\`src/worker.ts\`, \`.github/\`\n`;
const issue = (over: object = {}) => ({ number: 7, state: "open", title: "A thing (runway 9, part 1)", body: order(), author_association: "OWNER", labels: [{ name: "open:auto" }], ...over });
const errs = (r: { ok: boolean; errors?: string[] }) => { assert.equal(r.ok, false); return (r.errors ?? []).join(" | "); };

describe("open builders (runway 41): what may come back", () => {
  test("a good order gives its files and the models in the order they are tried", () => {
    const r = plan(issue());
    assert.deepEqual(r, { ok: true, models: inTurn(Object.values(MODELS), 7).join(" "), files: ["src/a.ts", "test/a.test.ts"] });
    assert.equal((plan(issue({ labels: ["open:hy4"] })) as { models: string }).models, MODELS.hy4);
  });

  test("a batch is spread: each order starts at the next model, and every model is still tried", () => {
    const all = Object.values(MODELS), first = Array.from({ length: all.length + 2 }, (_, i) => i + 1).map((number) => (plan(issue({ number })) as { models: string }).models.split(" "));
    for (const m of first) assert.deepEqual([...m].sort(), [...all].sort());
    assert.notEqual(first[0]![0], first[1]![0]); assert.equal(first[0]![0], first[all.length]![0]); assert.deepEqual(inTurn([], 5), []);
  });

  test("a model on trial is used only when its own label asks for it, and no name stands for two models", () => {
    for (const [name, id] of Object.entries(TRIAL)) {
      assert.equal((plan(issue({ labels: [`open:${name}`] })) as { models: string }).models, id);
      assert.ok(!Object.hasOwn(MODELS, name) && name !== "auto"); assert.match(id, /^opencode\/[a-z0-9.-]+$/);
      for (let number = 1; number < 9; number++) assert.ok(!(plan(issue({ number })) as { models: string }).models.includes(id));
    }
  });

  test("the list of files it may NOT touch is never read as files it may", () => {
    assert.deepEqual(filesOf(order()), { ok: true, files: ["src/a.ts", "test/a.test.ts"] });
  });

  test("refused: a stranger's order, a closed one, a pull request, one another builder has, no sprint, no label, two labels, an unknown model", () => {
    assert.match(errs(plan(issue({ author_association: "NONE" }))), /may write/);
    assert.match(errs(plan(issue({ author_association: "CONTRIBUTOR" }))), /may write/);
    assert.match(errs(plan(issue({ state: "closed" }))), /not open/);
    assert.match(errs(plan(issue({ pull_request: {} }))), /pull request/);
    assert.match(errs(plan(issue({ labels: ["open:auto", "ready"] }))), /another builder/);
    assert.match(errs(plan(issue({ title: "A thing" }))), /which sprint/);
    for (const labels of [[], ["open:auto", "open:hy4"]]) assert.match(errs(plan(issue({ labels }))), /exactly one/);
    for (const l of ["open:gpt", "open:constructor", "open:__proto__", "open:"]) assert.match(errs(plan(issue({ labels: [l] }))), /not a model/);
    assert.match(errs(plan(null)), /could not be read/);
  });

  test("refused: a file that exists already, a protected file, or a path that leaves the repo", () => {
    assert.match(errs(filesOf(order("`src/worker.ts`"))), /isn't marked \(new\)/);
    for (const p of ["../x.ts", "src/../../x.ts", "/etc/x.md", "src/./a.ts", ".github/workflows/x.yml", "src/.hidden/a.ts", "skills/x.md", "setup.sh", "src\\a.ts", "src/a.sh", "src/a b.ts", ""]) assert.ok(whyNotPath(p), p);
    for (const p of ["scripts/dispatch.mjs", "src/Merge.ts", "docs/AGENTS.md", "src/spec.ts"]) assert.match(String(whyNotPath(p)), /protected/, p);
    assert.equal(whyNotPath("src/prompt-score.ts"), null);
    assert.match(errs(filesOf(order("nothing here"))), /lists no files/);
    assert.match(errs(filesOf("no such part")), /no "Files you may touch"/);
  });

  const good = { files: [{ path: "src/a.ts", text: "export const a = 1;\n" }, { path: "test/a.test.ts", text: "// t\n" }] };
  test("what comes back is checked as if it were made up", () => {
    assert.equal(accept(order(), good).ok, true);
    assert.match(errs(accept(order(), { files: [...good.files, { path: ".github/workflows/x.yml", text: "x" }] })), /doesn't list it/);
    assert.match(errs(accept(order(), { files: [good.files[0]] })), /test\/a\.test\.ts: it didn't come back/);
    assert.match(errs(accept(order(), { files: [...good.files, good.files[0]] })), /twice/);
    assert.match(errs(accept(order(), { files: [{ path: "src/a.ts", text: " " }, good.files[1]] })), /empty/);
    assert.match(errs(accept(order(), { files: [{ path: "src/a.ts", text: "x".repeat(MAX_FILE_BYTES + 1) }, good.files[1]] })), /larger/);
    assert.match(errs(accept(order(), { files: [{ path: "src/a.ts", text: "a\u202eb" }, good.files[1]] })), /hidden/);
    assert.match(errs(accept(order(), good, (p: string) => p === "src/a.ts")), /has this file already/);
    for (const bad of [null, {}, { files: "x" }]) assert.match(errs(accept(order(), bad)), /could not be read/);
  });

  test("only listed, real files are read: a link is refused, an extra file is never seen", () => {
    const root = mkdtempSync(join(tmpdir(), "ob-")); mkdirSync(join(root, "src")); mkdirSync(join(root, "test"));
    writeFileSync(join(root, "src/a.ts"), "1"); writeFileSync(join(root, "src/evil.ts"), "2");
    assert.deepEqual(collect(order(), root), { ok: true, files: [{ path: "src/a.ts", text: "1" }], missing: ["test/a.test.ts"] });
    symlinkSync("/etc/hostname", join(root, "test/a.test.ts"));
    assert.match(errs(collect(order(), root)), /link/);
    const out = mkdtempSync(join(tmpdir(), "ob-")), root2 = mkdtempSync(join(tmpdir(), "ob-"));
    writeFileSync(join(out, "a.ts"), "x"); symlinkSync(out, join(root2, "src"));
    assert.match(errs(collect(order("`src/a.ts` (new)"), root2)), /link/);
  });

  test("the workflow: no secrets, no shared cache, and the job that may write never runs what came back", () => {
    const y = readFileSync(new URL("../.github/workflows/open-builder.yml", import.meta.url), "utf8");
    assert.doesNotMatch(y, /secrets\./); assert.doesNotMatch(y, /^\s*cache:/m); assert.doesNotMatch(y, /\bmerge\b.*gh|gh pr merge|wrangler/);
    const jobs = y.split(/^  (?=(?:plan|build|check|open):$)/m).slice(1);
    assert.equal(jobs.length, 4);
    for (const j of jobs) assert.equal(/: write/.test(j), j.startsWith("open:"), j.slice(0, 12));
    assert.doesNotMatch(jobs[3]!, /npm |npx|docker|--test/);
    assert.match(jobs[2]!, /--network none/);
    assert.match(jobs[1]!, /-v "\$RUNNER_TEMP\/work:\/work"/);
    // An issue's own words reach the shell only as variables, never pasted into a script.
    for (const run of y.split(/run: \|/).slice(1)) assert.doesNotMatch(run.split(/\n {6}- |\n {2}\w+:\n/)[0]!, /\$\{\{/);
  });
});

test("another label on the same order can't push a waiting build out of the line", () => {
  const yml = readFileSync(new URL("../.github/workflows/open-builder.yml", import.meta.url), "utf8");
  const group = /^ {2}group: (.+)$/m.exec(yml)?.[1] ?? "";
  assert.match(group, /issue\.number/);
  assert.match(group, /startsWith\(github\.event\.label\.name, 'open:'\) && 'build' \|\| github\.run_id/);
});
