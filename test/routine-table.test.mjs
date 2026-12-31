// Routine table tests (runway 88, part 1, issue #352).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  COULD_NOT_READ,
  NOT_ON_RECORD,
  attachRuns,
  cleanCell,
  collectRoutines,
  cronRunsPerWeek,
  formatRoutineTable,
  parseSourceTimers,
  parseWorkflowSchedules,
} from "../scripts/routine-table.mjs";

const SCRIPT = fileURLToPath(new URL("../scripts/routine-table.mjs", import.meta.url));

test("proof: every 30 minutes is 336 and hourly is 168", () => {
  assert.equal(cronRunsPerWeek("*/30 * * * *"), 336);
  assert.equal(cronRunsPerWeek("0 * * * *"), 168);
});

test("proof: weekday morning and stepped hour range", () => {
  assert.equal(cronRunsPerWeek("0 9 * * 1-5"), 5);
  // */20 -> 0, 20, 40 (3); 8-22 -> 15 hours; 3 * 15 * 7 = 315
  assert.equal(cronRunsPerWeek("*/20 8-22 * * *"), 315);
});

test("proof: broken schedules return null and display 'could not read'", () => {
  const broken = [
    "", " ", "*/30 * * *", "0 9 * * * *", "60 * * * *", "0 24 * * *", "0 9 * * 8",
    "*/0 * * * *", "5-2 * * * *", "0, * * * *", "abc def ghi jkl mno", "0 9 * * *\n0 10 * * *",
  ];
  for (const expr of broken) {
    assert.equal(cronRunsPerWeek(expr), null, `expected null for ${JSON.stringify(expr)}`);
  }
  const table = formatRoutineTable([{
    name: "Bad", source: ".github/workflows/bad.yml", line: 4, kind: "cron", schedule: "60 * * * *",
    runsPerWeek: null, totalRuns: 0, foundRuns: 0, emptyRuns: 0, mostlyEmpty: false, over168: false,
    eventAlternative: NOT_ON_RECORD,
  }]);
  assert.match(table, new RegExp(COULD_NOT_READ));
  assert.doesNotMatch(table, /\| 0 \|/);
});

test("proof: 9 empty runs in 10 is marked; 5 empty in 10 is not; over 168 is marked", () => {
  const routines = [
    { name: "Noisy", source: "w.yml", line: 1, kind: "cron", schedule: "*/30 * * * *", runsPerWeek: 336, eventAlternative: NOT_ON_RECORD },
    { name: "Hourly", source: "h.yml", line: 1, kind: "cron", schedule: "0 * * * *", runsPerWeek: 168, eventAlternative: NOT_ON_RECORD },
  ];
  const runs = [
    ...Array.from({ length: 9 }, () => ({ routine: "Noisy", found: false })),
    { routine: "Noisy", found: true },
    ...Array.from({ length: 5 }, () => ({ routine: "Hourly", found: false })),
    ...Array.from({ length: 5 }, () => ({ routine: "Hourly", found: true })),
  ];
  const out = attachRuns(routines, runs);
  assert.equal(out[0].mostlyEmpty, true);
  assert.equal(out[0].over168, true);
  assert.equal(out[1].mostlyEmpty, false);
  assert.equal(out[1].over168, false);
  assert.equal(out[0].foundRuns, 1);
  assert.equal(out[0].totalRuns, 10);
});

test("lists, names, and Sunday=7 work", () => {
  assert.equal(cronRunsPerWeek("0,30 9,17 * * MON-FRI"), 20);
  assert.equal(cronRunsPerWeek("0 12 * * 0,7"), 1);
  assert.equal(cronRunsPerWeek("0 0 1 JAN *") > 0, true);
});

test("event alternatives come only from comments; otherwise 'not on record'", () => {
  const yaml = [
    "name: Nightly Check", "on:", "  schedule:", "    # event: push to main",
    "    - cron: '0 2 * * *'", "    - cron: '0 3 * * *'",
  ].join("\n");
  const parsed = parseWorkflowSchedules(yaml, ".github/workflows/nightly.yml");
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].eventAlternative, "push to main");
  assert.equal(parsed[1].eventAlternative, NOT_ON_RECORD);
});

test("src timers and alarms are detected with static intervals", () => {
  const src = [
    "const POLL_MS = 30 * 60 * 1000;",
    "// alternative: webhook delivery",
    "setInterval(poll, POLL_MS);",
    "this.ctx.storage.setAlarm(Date.now() + 60 * 60 * 1000);",
    "async alarm() {",
    "  await run();",
    "}",
  ].join("\n");
  const found = parseSourceTimers(src, "src/worker.ts");
  assert.equal(found.length, 3);
  assert.equal(found[0].runsPerWeek, 336);
  assert.equal(found[0].eventAlternative, "webhook delivery");
  assert.equal(found[1].runsPerWeek, null); // an alarm fires once
  assert.match(found[1].schedule, /^once, 3600000ms/);
  assert.equal(found[1].eventAlternative, NOT_ON_RECORD);
  assert.equal(found[2].runsPerWeek, null);
});

test("break: empty input and missing directories", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-empty-"));
  try {
    assert.deepEqual(collectRoutines(dir), []);
    assert.deepEqual(parseWorkflowSchedules("", "a.yml"), []);
    assert.deepEqual(parseSourceTimers("", "a.ts"), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("break: two calls at once do not share state", async () => {
  const a = parseWorkflowSchedules("name: A\non:\n  schedule:\n    - cron: '0 * * * *'\n", "a.yml");
  const b = parseWorkflowSchedules("name: B\non:\n  schedule:\n    - cron: '0 9 * * 1-5'\n", "b.yml");
  const [ra, rb] = await Promise.all([
    Promise.resolve().then(() => attachRuns(a, [{ routine: "A", found: false }])),
    Promise.resolve().then(() => attachRuns(b, [{ routine: "B", found: true }])),
  ]);
  assert.equal(ra[0].mostlyEmpty, true);
  assert.equal(rb[0].mostlyEmpty, false);
});

test("break: restart in the middle and CLI output match", () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-cli-"));
  try {
    mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    const yaml = "name: Poll\non:\n  schedule:\n    - cron: '*/30 * * * *'\n";
    writeFileSync(join(dir, ".github", "workflows", "poll.yml"), yaml, "utf8");
    const runsFile = join(dir, "runs.json");
    writeFileSync(runsFile, JSON.stringify([{ routine: "Poll", found: false }]), "utf8");
    const outFile = join(dir, "out", "table.md");
    execFileSync(process.execPath, [SCRIPT, "--root", dir, "--runs", runsFile, "--out", outFile]);
    const first = readFileSync(outFile, "utf8");
    execFileSync(process.execPath, [SCRIPT, "--root", dir, "--runs", runsFile, "--out", outFile]);
    const second = readFileSync(outFile, "utf8");
    assert.equal(first, second);
    assert.match(first, /336/);
    assert.match(first, /mostly empty/);
    assert.match(first, /over 168\/week/);
    // Schedule file is unchanged.
    assert.equal(readFileSync(join(dir, ".github", "workflows", "poll.yml"), "utf8"), yaml);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("break: odd characters in names stay on one safe table line", () => {
  const odd = "bad|name\n@everyone\u202e\u0000ok";
  const cleaned = cleanCell(odd);
  assert.doesNotMatch(cleaned, /[\r\n@\u202e\u0000]/);
  assert.equal(cleaned.includes("\\|"), true);
});

test("an alarm is never counted as repeating, a run that says nothing is not an empty run, 31 February is unread", () => {
  const [a] = parseSourceTimers("await this.ctx.storage.setAlarm(Date.now() + 1000);", "src/x.ts");
  assert.equal(a.runsPerWeek, null);
  assert.equal(cronRunsPerWeek("0 9 31 2 *"), null);
  const [r] = attachRuns([{ name: "n", source: "s", line: 1, schedule: "x", runsPerWeek: 5 }], [{ name: "n" }, { name: "n" }, { name: "n", found: true }]);
  assert.equal(r.totalRuns, 1);
  assert.equal(r.mostlyEmpty, false);
});
