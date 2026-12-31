#!/usr/bin/env node
// What was planned against what was built (runway 167, part 1, #422).
// Pure code: no network, no model. Exits 2 when an issue or diff cannot be read.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "not", "are", "was", "were",
  "have", "has", "had", "but", "one", "two", "all", "any", "its", "their", "then", "than",
  "when", "where", "which", "who", "how", "what", "will", "can", "may", "only", "also", "each",
]);

function normalizePath(p) {
  return String(p || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^"+|"+$/g, "");
}

function section(md, heading) {
  const re = new RegExp(`^##\\s+${heading}\\s*$([\\s\\S]*?)(?=^##\\s+|(?![\\s\\S]))`, "im");
  const m = md.match(re);
  return m ? m[1].trim() : null;
}

/** Parse an issue markdown body into allowed files, what-to-build bullets, and proof lines. */
export function parseIssue(md) {
  if (typeof md !== "string" || !md.trim()) {
    return { status: "could not read", files: [], build: [], proof: [] };
  }
  const filesSec = section(md, "Files you may touch");
  const buildSec = section(md, "What to build");
  const proofSec = section(md, "Proof");
  const files = [];
  if (filesSec) {
    for (const m of filesSec.matchAll(/`([^`]+)`/g)) {
      const f = normalizePath(m[1]);
      if (f && !files.includes(f)) files.push(f);
    }
    if (files.length === 0) {
      for (const line of filesSec.split(/\r?\n/)) {
        const cleaned = line.replace(/^[-*]\s*/, "").replace(/\([^)]*\)/g, "").trim();
        for (const part of cleaned.split(",")) {
          const f = normalizePath(part);
          if (f && /[./]/.test(f) && !files.includes(f)) files.push(f);
        }
      }
    }
  }
  const build = buildSec
    ? buildSec
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*]\s*/, "").trim())
        .filter(Boolean)
    : [];
  const proof = proofSec
    ? proofSec
        .split(/[;\n]/)
        .map((l) => l.replace(/^[-*]\s*/, "").trim())
        .filter(Boolean)
    : [];
  const status = files.length === 0 && build.length === 0 && proof.length === 0 ? "not on record" : "ok";
  return { status, files, build, proof };
}

/** Parse a unified git diff. Renames are tracked as one entry with `from` and `to`. */
export function parseDiff(text) {
  if (typeof text !== "string") return { status: "could not read", changes: [], testText: "" };
  if (!text.trim()) return { status: "nothing was built", changes: [], testText: "" };
  const lines = text.split(/\r?\n/);
  const changes = [];
  let cur = null;
  let sawDiffHeader = false;
  const testLines = [];
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      sawDiffHeader = true;
      const m = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      if (!m) return { status: "could not read", changes: [], testText: "" };
      cur = { from: normalizePath(m[1]), to: normalizePath(m[2]), renamed: false, deleted: false, added: false };
      changes.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("rename from ")) {
      cur.from = normalizePath(line.slice("rename from ".length));
      cur.renamed = true;
    } else if (line.startsWith("rename to ")) {
      cur.to = normalizePath(line.slice("rename to ".length));
      cur.renamed = true;
    } else if (line.startsWith("new file mode ")) {
      cur.added = true;
    } else if (line.startsWith("deleted file mode ")) {
      cur.deleted = true;
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      const target = cur.to;
      if (/(^|\/)test\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(target)) {
        testLines.push(line.slice(1));
      }
    }
  }
  if (!sawDiffHeader) {
    return { status: "could not read", changes: [], testText: "" };
  }
  return { status: "ok", changes, testText: testLines.join("\n").toLowerCase() };
}

function keywords(sentence) {
  return [
    ...new Set(
      String(sentence || "")
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4 && !STOP_WORDS.has(w)),
    ),
  ];
}

function explainedInBody(file, prBody) {
  if (typeof prBody !== "string" || !prBody.trim()) return null;
  const base = file.split("/").pop() || file;
  for (const raw of prBody.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.includes(file) || (base.length >= 4 && line.includes(base))) {
      return line;
    }
  }
  return null;
}

/** Compare parsed plan and parsed diff, producing departures and proof hints. */
export function comparePlanAndDiff(plan, diff, prBody = "") {
  if (!plan || plan.status === "could not read") return { status: "could not read" };
  if (!diff || diff.status === "could not read") return { status: "could not read" };
  if (diff.status === "nothing was built") {
    return {
      status: "nothing was built",
      plannedFiles: plan.files,
      unplanned: [],
      missing: [...plan.files],
      unprovenHints: plan.proof.map((p) => ({ proof: p, hint: "hint: nothing was built" })),
      departures: [],
    };
  }
  const noFileList = plan.files.length === 0; // not on record: then no file can be called unplanned
  const plannedSet = new Set(plan.files.map(normalizePath));
  const touchedPlanned = new Set();
  const unplanned = [];
  const departures = [];
  for (const ch of diff.changes) {
    const inPlan = noFileList || plannedSet.has(ch.to) || (ch.renamed && plannedSet.has(ch.from));
    if (plannedSet.has(ch.to)) touchedPlanned.add(ch.to);
    if (ch.renamed && plannedSet.has(ch.from)) touchedPlanned.add(ch.from);
    if (ch.renamed) {
      if (!inPlan) {
        unplanned.push(`${ch.from} -> ${ch.to}`);
        const why = explainedInBody(ch.to, prBody) || explainedInBody(ch.from, prBody);
        departures.push({
          kind: "unplanned-rename",
          item: `${ch.from} -> ${ch.to}`,
          status: why ? "said why" : "not explained",
          note: why || "",
        });
      }
      continue;
    }
    if (!inPlan) {
      unplanned.push(ch.to);
      const why = explainedInBody(ch.to, prBody);
      departures.push({
        kind: "unplanned-file",
        item: ch.to,
        status: why ? "said why" : "not explained",
        note: why || "",
      });
    }
  }
  const missing = plan.files.filter((f) => !touchedPlanned.has(f));
  for (const f of missing) {
    const why = explainedInBody(f, prBody);
    departures.push({
      kind: "missing-planned-file",
      item: f,
      status: why ? "said why" : "not explained",
      note: why || "",
    });
  }
  const unprovenHints = [];
  for (const line of plan.proof) {
    const words = keywords(line);
    const matched = words.length > 0 && words.some((w) => diff.testText.includes(w));
    if (!matched) {
      unprovenHints.push({
        proof: line,
        hint: "hint: no added test line mentions the main words of this proof item",
      });
    }
  }
  return { status: "ok", fileList: noFileList ? "not on record" : "ok", plannedFiles: plan.files, unplanned, missing, unprovenHints, departures };
}

/** Three questions a person should be able to answer before merging, with answers underneath. */
export function quiz(plan, diff, prBody = "") {
  const report = comparePlanAndDiff(plan, diff, prBody);
  if (report.status === "could not read") {
    return [
      { question: "Can this change be compared to the plan?", answer: "No: could not read the issue or diff." },
      { question: "Which files left the plan?", answer: "could not read" },
      { question: "Are the proof items covered by tests?", answer: "could not read" },
    ];
  }
  if (report.status === "nothing was built") {
    return [
      { question: "What changed in the diff?", answer: "Nothing was built (empty diff)." },
      {
        question: "Which planned files are missing?",
        answer: report.missing.length ? report.missing.join(", ") : "nothing found",
      },
      { question: "Should this be merged now?", answer: "No: nothing was built." },
    ];
  }
  const unexplained = report.departures.filter((d) => d.status === "not explained");
  return [
    {
      question: "Did the diff change any file outside the plan?",
      answer: report.fileList === "not on record" ? "Can't tell: the plan names no files." : report.unplanned.length ? `Yes: ${report.unplanned.join(", ")}.` : "No unplanned files found.",
    },
    {
      question: "Are all departures from the plan explained in the pull request body?",
      answer:
        report.departures.length === 0
          ? "No departures found."
          : unexplained.length === 0
            ? `Yes: all ${report.departures.length} departure(s) said why.`
            : `No: ${unexplained.length} not explained (${unexplained.map((d) => d.item).join(", ")}).`,
    },
    {
      question: "Are there proof items with no matching test words (hint only)?",
      answer: report.unprovenHints.length
        ? `Hint: ${report.unprovenHints.length} proof item(s) had no matching test line words.`
        : "No missing proof hints found.",
    },
  ];
}

export function formatReport(report, questions) {
  if (report.status === "could not read") return "could not read\n";
  if (report.status === "nothing was built") {
    return (
      [
        "Status: nothing was built",
        `Missing planned files: ${report.missing.length ? report.missing.join(", ") : "none"}`,
        "",
        "Quiz:",
        ...questions.flatMap((q, i) => [`${i + 1}. ${q.question}`, `   Answer: ${q.answer}`]),
      ].join("\n") + "\n"
    );
  }
  const lines = [
    `Status: ${report.status}`,
    `Unplanned files: ${report.fileList === "not on record" ? "can't tell, the plan names no files" : report.unplanned.length ? report.unplanned.join(", ") : "nothing found"}`,
    `Planned files not changed: ${report.missing.length ? report.missing.join(", ") : "nothing found"}`,
    `Proof hints (hint only): ${report.unprovenHints.length}`,
  ];
  for (const h of report.unprovenHints) lines.push(`- ${h.proof} (${h.hint})`);
  lines.push("Departures:");
  if (!report.departures.length) lines.push("- nothing found");
  for (const d of report.departures) {
    lines.push(`- ${d.kind}: ${d.item} [${d.status}]${d.note ? " — " + d.note : ""}`);
  }
  lines.push("", "Quiz:");
  questions.forEach((q, i) => {
    lines.push(`${i + 1}. ${q.question}`, `   Answer: ${q.answer}`);
  });
  return lines.join("\n") + "\n";
}

function parseArgs(argv) {
  const out = { issue: null, diff: null, body: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--issue") out.issue = argv[++i] ?? null;
    else if (a === "--diff") out.diff = argv[++i] ?? null;
    else if (a === "--body") out.body = argv[++i] ?? null;
    else if (a === "--out") out.out = argv[++i] ?? null;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.issue || !args.diff) {
    console.error("could not read: pass --issue <file> --diff <file>");
    process.exitCode = 2;
    return;
  }
  let issueMd, diffText, prBody = "";
  try {
    issueMd = readFileSync(args.issue, "utf8");
    diffText = readFileSync(args.diff, "utf8");
    if (args.body) prBody = readFileSync(args.body, "utf8");
  } catch {
    console.error("could not read input file");
    process.exitCode = 2;
    return;
  }
  const plan = parseIssue(issueMd);
  const diff = parseDiff(diffText);
  if (plan.status === "could not read" || diff.status === "could not read") {
    console.error("could not read: issue or diff is malformed");
    process.exitCode = 2;
    return;
  }
  const report = comparePlanAndDiff(plan, diff, prBody);
  const text = formatReport(report, quiz(plan, diff, prBody));
  if (args.out) writeFileSync(args.out, text, "utf8");
  else process.stdout.write(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
