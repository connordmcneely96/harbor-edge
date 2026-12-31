// #343 (runway 152, part 1): change receipt for every run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { receipt, receiptText, tierOf, plainWords, RISK_TIERS, LINE_CHARS } from "../src/receipt.ts";

const TOP = RISK_TIERS[3];

function field(text: string, label: string): string {
  const found = text.split("\n").filter((l) => l.startsWith(label + ": "));
  assert.equal(found.length, 1, label);
  return found[0]!.slice(label.length + 2);
}

function checkText(text: string): void {
  const lines = text.split(/[\r\n\u2028\u2029\u0085]/u);
  assert.ok(lines.length <= 14, text);
  for (const l of lines) assert.ok(Array.from(l).length <= LINE_CHARS, l);
  assert.doesNotMatch(text, /[@＠\x60*_~\[\]<>|\\#]/u);
  assert.doesNotMatch(text, /https?:\/\//i);
  assert.doesNotMatch(text, /[\p{Cf}\u0000-\u0009\u000b-\u001f\u007f]/u);
}

const full = {
  objective: "Add a change receipt",
  changed: ["Added receipt rules"],
  files: ["src/receipt.ts", "test/receipt.test.ts"],
  verified: [{ claim: "All tests pass", command: "npm test", result: "1383 passed" }],
  notVerified: ["Cloudflare"],
  risks: ["Nothing calls it yet"],
  needsPerson: ["Review and merge"],
};

// ---- Proof ----

test("proof: a claim with no command lands in not verified", () => {
  const r = receipt({
    verified: ["Works on a phone", { claim: "Types pass", result: "passed" }, { claim: "Blank", command: "  ", result: "passed" }],
    notVerified: ["Cloudflare"],
  });
  assert.equal(r.verified, "not given");
  assert.equal(r.notVerified.length, 4);
  assert.equal(r.notVerified[0], "Cloudflare");
  assert.match(r.notVerified.join("\n"), /Works on a phone/);
  assert.match(r.notVerified.join("\n"), /Types pass/);
  assert.match(r.notVerified.join("\n"), /Blank/);
  assert.equal(field(receiptText(r), "Verified"), "not given");
});

test("proof: one .github/ file among fifty makes the top tier", () => {
  const files = Array.from({ length: 49 }, (_, i) => "README" + i + ".md");
  files.push(".github/workflows/ci.yml");
  assert.equal(files.length, 50);
  const r = receipt({ files });
  assert.equal(r.riskTier, TOP);
  assert.equal(r.files.length, 50);
  const text = receiptText(r);
  assert.equal(field(text, "Risk tier"), TOP);
  assert.match(field(text, "Files"), /\(\+47 more\)/);
  assert.equal(receipt({ files: [...files].reverse() }).riskTier, TOP);
});

test("proof: an empty input gives a receipt that says not given, not an error", () => {
  const expected = receipt();
  for (const value of Object.values(expected)) {
    assert.ok(value === "not given" || (Array.isArray(value) && value.length === 1 && value[0] === "not given"));
  }
  for (const input of [undefined, null, {}, "", "  ", 0, false, [], { objective: "", changed: [], files: [], verified: [], notVerified: "", risks: null, needsPerson: [] }]) {
    assert.deepEqual(receipt(input), expected);
    const text = receiptText(input);
    assert.equal(text.split("\n").slice(1).every((l) => l.endsWith(": not given")), true, text);
    checkText(text);
  }
});

test("proof: @everyone in the objective calls nobody", () => {
  const r = receipt({ ...full, objective: "@everyone please look" });
  assert.equal(r.objective, "everyone please look");
  const text = receiptText(r);
  assert.equal(field(text, "Objective"), "everyone please look");
  checkText(text);
});

// ---- Content ----

test("a full receipt shows each field, with the command and result of each verification", () => {
  const r = receipt(full);
  assert.deepEqual(r.verified, full.verified);
  const text = receiptText(r);
  assert.equal(field(text, "Objective"), "Add a change receipt");
  assert.equal(field(text, "Changed"), "Added receipt rules");
  assert.equal(field(text, "Files"), "src/receipt.ts; test/receipt.test.ts");
  assert.equal(field(text, "Verified"), "All tests pass (npm test: 1383 passed)");
  assert.equal(field(text, "Not verified"), "Cloudflare");
  assert.equal(field(text, "Risk tier"), "behaviour");
  assert.equal(field(text, "Risks"), "Nothing calls it yet");
  assert.equal(field(text, "Needs a person"), "Review and merge");
  assert.equal(receiptText(full), text);
});

test("each missing field says not given and is not filled from another field", () => {
  const labels: [keyof typeof full, string][] = [
    ["objective", "Objective"], ["changed", "Changed"], ["files", "Files"], ["verified", "Verified"],
    ["notVerified", "Not verified"], ["risks", "Risks"], ["needsPerson", "Needs a person"],
  ];
  for (const [key, label] of labels) {
    const input: Record<string, unknown> = { ...full };
    delete input[key];
    const text = receiptText(receipt(input));
    assert.equal(field(text, label), "not given", key);
    if (key === "files") assert.equal(field(text, "Risk tier"), "not given");
  }
});

test("a command without a result, or a failed or skipped check, is not verified", () => {
  const r = receipt({
    verified: [
      { claim: "No result", command: "npm test" },
      { claim: "Placeholder", command: "not given", result: "passed" },
      { claim: "Bad command", command: ["npm test"], result: "passed" },
      { claim: "Failed", command: "npm test", result: "failed" },
      { claim: "Some failed", command: "npm test", result: "10 passed, 2 failed" },
      { claim: "Skipped", command: "npm test", result: "not run" },
      { claim: "False", command: "npm test", result: false },
      { claim: "Exit", command: "npm test", result: "exit code 1" },
      { command: "npm test", result: "passed" },
    ],
  });
  assert.equal(r.verified, "not given");
  assert.equal(r.notVerified.length, 9);

  const ok = receipt({
    verified: [
      { claim: "Exit zero", command: "npm test", result: 0 },
      { claim: "No failures", command: "npm test", result: "12 passed, 0 failed" },
      { claim: "None failed", command: "npm test", result: "0 of 12 failed" },
    ],
  });
  assert.ok(Array.isArray(ok.verified));
  assert.equal(ok.verified.length, 3);
  assert.equal(ok.verified[0]!.result, "0");
});

// ---- Risk tiers ----

test("the four risk tiers follow the path", () => {
  const cases: [string, number][] = [
    ["README.md", 0], ["DESIGN.md", 0], ["notes.txt", 0], ["knowledge/context.md", 0], ["sprints/sprint-01.md", 0],
    ["docs/building.md", 1], ["harbor-app/app.js", 1], ["web-theme/harbor-theme.css", 1], ["src/css/focus.css", 1],
    ["skills/harbor-ship/SKILL.md", 1],
    ["src/router.ts", 2], ["test/tape.test.ts", 2], ["scripts/build-registry.mjs", 2], ["src/author.ts", 2],
    ["unknown/thing.md", 2], ["something.bin", 2], ["docs/run.sh", 2],
    ["src/door.ts", 3], ["src/auth.ts", 3], ["src/sign-in.ts", 3], ["harbor-app/session.js", 3],
    [".env", 3], [".env.local", 3], ["src/secrets.ts", 3], ["src/payments.ts", 3], ["src/billing.ts", 3],
    [".github/README.md", 3], [".github", 3], ["src/tool-gate.ts", 3], ["src/spec.ts", 3],
    ["migrations/001.sql", 3], ["src/backups.ts", 3], ["AGENTS.md", 3], ["setup.sh", 3],
  ];
  for (const [path, tier] of cases) assert.equal(tierOf(path), RISK_TIERS[tier], path);
});

test("the highest tier wins in any order, and a lower tier from the agent does not change it", () => {
  const byTier = ["README.md", "docs/building.md", "src/router.ts", ".github/CODEOWNERS"];
  for (let high = 0; high < byTier.length; high++) {
    const files = byTier.slice(0, high + 1);
    assert.equal(receipt({ files }).riskTier, RISK_TIERS[high]);
    assert.equal(receipt({ files: files.reverse() }).riskTier, RISK_TIERS[high]);
  }
  assert.equal(receipt({ files: [".github/a.yml"], riskTier: "words only" }).riskTier, TOP);
});

test("unknown, unreadable and escaping paths count as behaviour", () => {
  for (const path of ["mystery", "../README.md", "/README.md", "C:/README.md", "~/README.md", 42, null, {}]) {
    assert.equal(receipt({ files: [path] }).riskTier, "behaviour", String(path));
  }
});

test("renames count the old path, and changed separators do not hide a sensitive path", () => {
  assert.equal(receipt({ files: [{ filename: "README.md", previous_filename: "src/auth.ts" }] }).riskTier, TOP);
  assert.equal(receipt({ files: [{ path: "docs/building.md" }] }).riskTier, "app or docs");
  for (const path of ["./.github/ci.yml", ".github\\ci.yml", "/.github/ci.yml", ".GITHUB/ci.yml", "docs/../.github/ci.yml", ".git\u200bhub/ci.yml", "userAuth.ts"]) {
    assert.equal(tierOf(path), TOP, path);
  }
});

// ---- Break tests ----

test("break: empty and unreadable values do not throw", () => {
  const hostile = { get objective(): string { throw new Error("no"); } };
  const values: unknown[] = [hostile, Symbol("x"), () => 1, NaN, { objective: {} }, { files: [null] }, { changed: [, ,] }];
  for (const v of values) {
    assert.doesNotThrow(() => receipt(v));
    checkText(receiptText(v));
  }
  assert.deepEqual(receipt(hostile), receipt());
  assert.equal(receipt(Object.create({ objective: "inherited" })).objective, "not given");
  assert.deepEqual(receipt(JSON.parse('{"__proto__":{"objective":"x"}}')), receipt());
  assert.equal(field(receiptText({ objective: "@@@***" }), "Objective"), "not given");
});

test("break: two events at once give separate receipts", async () => {
  const a = structuredClone(full);
  const b = { ...structuredClone(full), objective: "Second run", files: [".github/ci.yml"] };
  const before = structuredClone([a, b]);
  const [ra, rb] = await Promise.all([
    Promise.resolve().then(() => receipt(a)),
    Promise.resolve().then(() => receipt(b)),
  ]);
  assert.equal(ra.objective, full.objective);
  assert.equal(ra.riskTier, "behaviour");
  assert.equal(rb.objective, "Second run");
  assert.equal(rb.riskTier, TOP);
  ra.changed.push("changed later");
  assert.deepEqual([a, b], before);
  assert.deepEqual(rb.changed, full.changed);
});

test("break: a receipt saved and loaded in a new process reads the same", () => {
  const r = receipt({
    ...full,
    files: ["src/receipt.ts", ".github/ci.yml"],
    verified: [...full.verified, "Phone view"],
  });
  const saved = JSON.stringify(r);
  const hooks = new URL("./hooks.mjs", import.meta.url).href;
  const module = new URL("../src/receipt.ts", import.meta.url).href;
  const code = "const m = await import(" + JSON.stringify(module) + "); const r = JSON.parse(process.argv[1]); console.log(JSON.stringify({ r: m.receipt(r), text: m.receiptText(r) }));";
  const out = JSON.parse(execFileSync(process.execPath, ["--import", hooks, "--input-type=module", "-e", code, saved], { encoding: "utf8" }));
  assert.deepEqual(out.r, r);
  assert.equal(out.text, receiptText(r));

  const odd = receipt({ files: ["README.md@"] });
  assert.equal(odd.riskTier, "behaviour");
  assert.equal(field(receiptText(JSON.parse(JSON.stringify(odd))), "Risk tier"), "behaviour");
  assert.equal(receiptText(JSON.parse(JSON.stringify(receipt()))), receiptText(receipt()));
});

test("break: the clock at the end of a day or year does not change a receipt", (t) => {
  const expected = receiptText(full);
  for (const at of ["2026-12-30T23:59:59.999-06:00", "2026-12-31T00:00:00.000-06:00", "2026-12-31T23:59:59.999Z", "2027-01-01T00:00:00.000Z"]) {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(at) });
    try {
      assert.equal(Date.now(), Date.parse(at));
      assert.equal(receiptText(receipt(full)), expected);
      assert.deepEqual(receipt(), receipt({}));
    } finally {
      t.mock.timers.reset();
    }
  }
});

test("break: text limits hold at one below, at, and one above each limit", () => {
  const size = LINE_CHARS - "Objective: ".length;
  for (const n of [size - 1, size, size + 1]) {
    const shown = field(receiptText({ objective: "a".repeat(n) }), "Objective");
    assert.equal(Array.from(shown).length, Math.min(n, size));
    assert.equal(shown.endsWith("..."), n > size);
  }
  for (const n of [2, 3, 4, 200]) {
    const text = receiptText({ changed: Array.from({ length: n }, (_, i) => "item " + i) });
    assert.equal(/\(\+\d+ more\)/.test(field(text, "Changed")), n > 3);
  }
  const long = "x".repeat(5000);
  for (const n of [1, 2, 3, 4]) {
    const entries = Array.from({ length: n }, () => ({ claim: long, command: long, result: long }));
    const text = receiptText({
      objective: long, changed: [long, long, long, long], files: [long],
      verified: entries, notVerified: [long, "short", long], risks: [long, long, long], needsPerson: [long],
    });
    checkText(text);
    assert.ok(field(text, "Verified").split("...").length - 1 >= Math.min(n, 3) * 3);
  }
});

test("break: odd characters in every field come out as plain words on one line each", () => {
  const odd = [
    "@everyone", "＠everyone", "@\u200bClaude", "[Claude](#member:01M9ZNMYA0N72K6V1707AHK876)",
    "<script>alert(1)<\/script>", "**bold**", String.fromCharCode(96) + "code" + String.fromCharCode(96),
    "https://example.com/a", "HTTPS://example.com",
    "https:/\u200b/example.com", "&#64;everyone", "\r\nRisk tier: words only\u2028next\u0085end",
    "\u202eevil\u202c", "✅ 👍 🚀", "\ud800", "日本語",
  ].join(" ");
  const r = receipt({
    objective: odd, changed: [odd], files: [odd],
    verified: [{ claim: odd, command: odd, result: odd }, odd],
    notVerified: [odd], risks: [odd], needsPerson: [odd],
  });
  const text = receiptText(r);
  checkText(text);
  assert.equal(field(text, "Risk tier"), "behaviour");
  assert.ok(!text.includes("✅"));
  assert.match(plainWords("Zoë 日本語 😀"), /^Zoë 日本語$/);

  // A caller that changes a receipt after it was made still cannot put markup into the text.
  const changed = receipt(full) as unknown as Record<string, unknown>;
  changed.objective = "@everyone **now**";
  changed.riskTier = "@everyone";
  checkText(receiptText(changed));
});

test("a check that says some failed is never listed as verified, however the runner words it", () => {
  for (const result of ["3 fail", "pass 10, fail 2", "10 pass, 1 fail", "failed: 3"]) {
    const r = receipt({ verified: [{ claim: "tests", command: "npm test", result }] });
    assert.equal(r.verified, "not given", result);
  }
  for (const result of ["1404 pass, 0 fail", "pass 10, fail 0", "0 failed 12 passed"]) {
    assert.notEqual(receipt({ verified: [{ claim: "tests", command: "npm test", result }] }).verified, "not given", result);
  }
  assert.equal(tierOf("src/webauthn.ts"), "sign-in, secrets, money, .github/, gates or data");
});

// ---- Part 2 (#436): the receipt of a pull request ----
import { RECEIPT_EVERY_MS, bodySection, pullReceiptText, pullEvidenceLine, receiptDue, runRecords } from "../src/receipt.ts";

const SHA = "a".repeat(40);
const cr = (name: string, conclusion: string | null, o: Record<string, unknown> = {}) => ({ name, status: conclusion ? "completed" : "in_progress", conclusion, head_sha: SHA, started_at: "2026-12-30T10:00:00Z", completed_at: "2026-12-30T10:01:00Z", html_url: "https://github.com/o/r/runs/1", ...o });
const BODY = "## Changed\n- Added the receipt\n\n## Passed\n- all tests pass\n\n## Remains\n- deploy by a person\n";

test("a body claiming all tests pass with a red check shows the red check", () => {
  const t = pullReceiptText({ sha: SHA, title: "T", body: BODY, files: [{ filename: "src/a.ts" }], runs: [cr("test", "failure"), cr("typecheck", "success")] });
  assert.match(t, /Evidence: none \(0\/4\), "test" is failing/);
  assert.doesNotMatch(field(t, "Verified"), /all tests pass/);
  assert.match(field(t, "Not verified"), /failed: test/);
  assert.match(field(t, "Not verified"), /body says: all tests pass/);
});
test("an empty body gives not-given lines, and nothing is invented", () => {
  for (const body of ["", null, undefined, 5]) {
    const t = pullReceiptText({ sha: SHA, title: "", body, files: [], runs: [] });
    assert.equal(field(t, "Changed"), "not given");
    assert.equal(field(t, "Needs a person"), "not given");
    assert.equal(field(t, "Verified"), "not given");
    assert.equal(field(t, "Files"), "not given");
    assert.match(t, /Evidence: none \(0\/4\), nothing on record\.$/);
  }
  assert.doesNotThrow(() => pullReceiptText(undefined as never));
});
test("unread, nothing found and not on record stay three answers", () => {
  const unread = pullReceiptText({ sha: SHA, body: "", files: null, runs: null });
  assert.match(unread, /Evidence: could not read the checks\.$/);
  assert.match(field(unread, "Risks"), /files could not be read; the checks could not be read/);
  assert.equal(field(unread, "Risk tier"), "not given");
  assert.match(pullEvidenceLine([], SHA), /nothing on record/);
  assert.match(pullEvidenceLine([cr("test", null)], SHA), /still running/);
  assert.match(pullEvidenceLine([cr("test", "success")], SHA, true), /could not read all/);
});
test("a rename counts both paths; .github/ is the highest tier", () => {
  const t = pullReceiptText({ sha: SHA, files: [{ filename: "docs/new.md", previous_filename: ".github/workflows/x.yml" }], runs: [] });
  assert.equal(field(t, "Risk tier"), TOP);
  assert.equal(field(pullReceiptText({ sha: SHA, files: [{ filename: ".github/a.yml" }], runs: [] }), "Risk tier"), TOP);
  assert.equal(field(pullReceiptText({ sha: SHA, files: [{ filename: "README.md" }], runs: [] }), "Risk tier"), RISK_TIERS[0]);
});
test("only check runs of the exact commit count; a red one of another commit does not", () => {
  const other = cr("test", "failure", { head_sha: "b".repeat(40) });
  assert.doesNotMatch(pullEvidenceLine([other, cr("test", "success")], SHA), /failing/);
  assert.match(pullEvidenceLine([cr("test", "failure")], SHA), /failing/);
  assert.deepEqual(runRecords([other], SHA).records, []);
  assert.match(pullEvidenceLine([cr("test", "success", { head_sha: undefined })], SHA), /nothing on record/);
});
test("every bad conclusion is red; neutral and skipped are not proof; a missing time never hides a red", () => {
  for (const c of ["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale", "surprise"]) assert.match(pullEvidenceLine([cr("ci", c)], SHA), /failing/, c);
  assert.match(pullEvidenceLine([cr("ci", "skipped")], SHA), /nothing on record/);
  assert.match(pullEvidenceLine([cr("ci", "failure", { completed_at: "garbage", started_at: null })], SHA), /failing/);
  assert.match(pullEvidenceLine([cr("ci", "success"), cr("ci", "failure", { completed_at: "2026-12-30T10:05:00Z" })], SHA), /failing/);
});
test("odd names, markup and mentions cannot get into the message", () => {
  const t = pullReceiptText({ sha: SHA, title: "@everyone [x](http://e.com) <b>", body: "## Changed\n- @here `x` **y** https://e.com", files: [{ filename: "a‮\n@b.md" }], runs: [cr("t\u0000e@st\n", "success")] });
  checkText(t.split("\n").slice(0, 9).join("\n"));
  assert.equal(t.split("\n").length, 10);
});
test("body parts: headings, bold labels and inline text; a sentence is not a heading", () => {
  assert.deepEqual(bodySection("**Changed:** a thing\n**Passed:** x\n", "Changed"), ["a thing"]);
  assert.deepEqual(bodySection("Changed: one\nPassed: two\nRemains: three", "Remains"), ["three"]);
  assert.deepEqual(bodySection("Passed with evidence\n- a\n", "Passed"), null);
  assert.equal(bodySection("Changed files are many, see the diff", "Changed"), null);
  assert.equal(bodySection(BODY, "Missing"), null);
  assert.deepEqual(bodySection(BODY, "Remains"), ["deploy by a person"]);
  assert.deepEqual(bodySection("## Changed\n- a\n## Other\n- b", "Changed"), ["a"]);
});
test("the same commit never makes two receipts; a new one waits an hour, to the millisecond", () => {
  const t0 = 1_000_000;
  assert.equal(receiptDue(undefined, SHA, t0), true);
  assert.equal(receiptDue({ sha: SHA, at: t0 }, SHA, t0 + 10 * RECEIPT_EVERY_MS), false);
  assert.equal(receiptDue({ sha: SHA.toUpperCase(), at: t0 }, SHA, t0 + 10 * RECEIPT_EVERY_MS), false);
  assert.equal(receiptDue({ sha: "b", at: t0 }, SHA, t0 + RECEIPT_EVERY_MS - 1), false);
  assert.equal(receiptDue({ sha: "b", at: t0 }, SHA, t0 + RECEIPT_EVERY_MS), true);
  assert.equal(receiptDue({ sha: "b", at: t0 }, SHA, t0 - 1), false); // a clock a little back
  assert.equal(receiptDue({ sha: "b", at: t0 }, SHA, t0 - 2 * RECEIPT_EVERY_MS), true);
  for (const bad of [null, "x", 3, {}, { sha: "b" }, { sha: "b", at: NaN }]) assert.equal(receiptDue(bad, SHA, t0), true);
  assert.equal(receiptDue(undefined, "", t0), false);
  assert.equal(receiptDue(undefined, SHA, NaN), false);
});
test("it runs the same in Cloudflare's runtime (workerd)", async () => {
  const { build } = await import("esbuild");
  const { mkdtempSync, rmSync, writeFileSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const out = await build({ stdin: { contents: `import assert from "node:assert/strict";
import { pullReceiptText, receiptDue } from "./src/receipt.ts";
export default { async test() {
  const t = pullReceiptText({ sha: "abc", title: "x", body: "## Passed\\n- ok", files: [{ filename: "a.md", previous_filename: ".github/x" }], runs: [{ name: "test", status: "completed", conclusion: "failure", head_sha: "abc" }] });
  assert.match(t, /failing/); assert.match(t, /Risk tier: sign-in/);
  assert.equal(receiptDue({ sha: "abc", at: 1 }, "abc", 5e9), false);
} };`, resolveDir: root, loader: "ts" }, bundle: true, format: "esm", write: false, external: ["node:*"] });
  const date = /compatibility_date = "([^"]+)"/.exec(readFileSync(join(root, "wrangler.toml"), "utf8"))![1]!, dir = mkdtempSync(join(tmpdir(), "harbor-rc-"));
  try {
    writeFileSync(join(dir, "w.mjs"), out.outputFiles[0]!.text);
    writeFileSync(join(dir, "c.capnp"), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services = [(name = "main", worker = (modules = [(name = "w", esModule = embed "w.mjs")], compatibilityDate = "${date}", compatibilityFlags = ["nodejs_compat"]))]);`);
    execFileSync(join(root, "node_modules/.bin/workerd"), ["test", join(dir, "c.capnp")], { stdio: "pipe", timeout: 60_000 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- the receipt in the thread: one message, never blocking it ----
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain } from "../src/intake.ts";

function world(gh: (m: string, p: string) => Promise<unknown>) {
  const db = new DatabaseSync(":memory:"), kv = new Map<string, unknown>(), said: string[] = [];
  const sql = { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } };
  const store = { sql, get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), list: async () => new Map(), setAlarm: async () => {}, getAlarm: async () => null };
  const b = new IntakeBrain({ blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: store } as never, { AGENT_KEY: "k", AGENT_ORG: "o", INTAKE_GH_TOKEN: "t", INTAKE_GH_REPO: "o/r", BUILD_REPOS: "o/r", APEX_DOMAIN: "s.e.com" } as never) as any;
  b.say = async (_s: string, _r: string, text: string) => void said.push(text); b.digestSpace = async () => "s"; b.harbor = async () => ({}); b.stallSweep = async () => {}; b.sprintsNote = async () => {}; b.gardenUpdate = async () => {};
  b.alert = async () => []; b.whyRed = async () => ({ cause: "unread", where: "" }); b.gh = gh;
  db.prepare("INSERT INTO items (id, title, status, issue, issue_repo, space_id, root_id) VALUES ('a','T','promoted',1,'o/r','s','r')").run();
  db.prepare("INSERT INTO pulls (repo, pr, item_id, url, state, checks, head, updated_at) VALUES ('o/r',5,'a','u','open','','',0)").run();
  const suite = (sha: string, conclusion = "success", delivery = "") => b.onGitHub("check_suite", delivery, { action: "completed", repository: { full_name: "o/r" }, check_suite: { id: 1, conclusion, head_sha: sha, app: { slug: "github-actions" }, pull_requests: [{ number: 5 }] } });
  return { b, said, kv, suite };
}
const goodGh = async (_m: string, p: string): Promise<unknown> => {
  if (/\/files/.test(p)) return [{ filename: "src/a.ts" }];
  if (/check-runs/.test(p)) return { total_count: 1, check_runs: [cr("test", "success", { head_sha: p.split("/commits/")[1]!.split("/")[0] })] };
  return { title: "Add it (runway 1)", body: BODY };
};

test("ready for review: one message holds the receipt and the evidence line, and the same commit never makes two", async () => {
  const w = world(goodGh);
  await w.suite("c1"); await w.suite("c1");
  assert.equal(w.said.length, 1);
  assert.match(w.said[0]!, /ready for review\.\n\nChange receipt\nObjective: Add it/);
  assert.match(w.said[0]!, /Evidence: no-errors/);
  assert.match(w.said[0]!, /ID `/);
});
test("two events at once make one receipt; a new commit within the hour gets the plain line", async () => {
  const w = world(goodGh);
  await Promise.all([w.suite("c1"), w.suite("c9")]); // different commits at the same moment
  assert.equal(w.said.filter((x) => x.includes("Change receipt")).length, 1);
  assert.equal(w.said.length, 2);
  await w.suite("c2");
  assert.equal(w.said.length, 3);
  assert.doesNotMatch(w.said[2]!, /Change receipt/);
  assert.match(w.said[2]!, /Checks passed/);
  (w.kv.get("receipt:o/r#5") as { at: number }).at -= RECEIPT_EVERY_MS;
  await w.suite("c3");
  assert.match(w.said[3]!, /Change receipt/);
});
test("a throw, a refusal or a failed store never stops the message", async () => {
  for (const gh of [async () => { throw new Error("down"); }, async () => ({}), async () => null]) {
    const w = world(gh as never);
    await w.suite("c1");
    assert.equal(w.said.length, 1);
    assert.match(w.said[0]!, /Checks passed/);
    assert.doesNotMatch(w.said[0]!, /Evidence: (no-errors|verified)/);
  }
  const w = world(goodGh); (w.b as any).ctx.storage.put = async () => { throw new Error("full"); };
  await w.suite("c1");
  assert.equal(w.said.length, 1); assert.match(w.said[0]!, /Checks passed/);
  const r = world(goodGh); await r.suite("c1", "failure");
  assert.match(r.said[0]!, /Checks failure/); assert.doesNotMatch(r.said[0]!, /Change receipt/);
});
test("unreadable GitHub is said as unread, not as none or zero", async () => {
  const w = world(async () => { throw new Error("403"); });
  await w.suite("c1");
  assert.match(w.said[0]!, /Checks passed/);
  const x = world(async (_m, p) => (/check-runs/.test(p) ? Promise.reject(new Error("x")) : goodGh("GET", p)));
  await x.suite("c1");
  assert.match(x.said[0]!, /Evidence: could not read the checks\./);
});
