// Runway 269, part 1: a prompt gets a score out of 20. Below 14 it is not used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  SHEET,
  checkScore,
  mayShip,
  baseline,
  tricks,
  type CheckedScore,
  type ShipDecision,
  type BaselineEntry,
  type Trick,
  type SheetQuestion,
} from "../src/prompt-score.ts";

const T0 = 1_000_000;
const errs = (r: { ok: boolean }): string[] => (r.ok ? [] : (r as { errors: string[] }).errors);
const firstId = SHEET[0]!.id;

const full = (
  points: Record<string, number> = {},
  reasons: Record<string, string> = {},
): Record<string, { points: number; reason?: string }> => {
  const out: Record<string, { points: number; reason?: string }> = {};
  for (const q of SHEET) {
    const p = points[q.id] ?? 2;
    out[q.id] = reasons[q.id] ? { points: p, reason: reasons[q.id] } : { points: p };
  }
  return out;
};

/** Exactly `total` points: 0 or 1 always carry a reason. */
const scored = (total: number): Record<string, { points: number; reason?: string }> => {
  const points: Record<string, number> = {};
  const reasons: Record<string, string> = {};
  let left = total;
  for (const q of SHEET) {
    const p = Math.min(2, left);
    left -= p;
    points[q.id] = p;
    if (p <= 1) reasons[q.id] = "Gap is named in the note.";
  }
  return full(points, reasons);
};

const okScore = (sheet: unknown, answers: unknown, grader: unknown = "Gemini", writer: unknown = "Claude"): CheckedScore => {
  const r = checkScore(sheet, answers, grader, writer);
  assert.ok(r.ok, JSON.stringify(errs(r)));
  return r;
};

const okShip = (score: unknown, before?: unknown): ShipDecision => {
  const r = mayShip(score, before);
  assert.ok(r.ok, JSON.stringify(errs(r)));
  return r;
};

const okBaseline = (list: unknown): BaselineEntry[] => {
  const r = baseline(list);
  assert.ok(r.ok, JSON.stringify(errs(r)));
  return r.entries;
};

const okTricks = (list: unknown, now: unknown = T0): Trick[] => {
  const r = tricks(list, now);
  assert.ok(r.ok, JSON.stringify(errs(r)));
  return r.entries;
};

test("SHEET: ten questions, 0 to 2 points each, 20 in all, frozen", () => {
  assert.equal(SHEET.length, 10);
  assert.equal(new Set(SHEET.map((q) => q.id)).size, 10);
  for (const q of SHEET) {
    assert.equal(q.max, 2);
    assert.ok(q.question.trim().endsWith("?"));
    assert.ok(q.question.length > 8);
  }
  assert.equal(SHEET.reduce((n, q) => n + q.max, 0), 20);
  assert.throws(() => { (SHEET[0] as { max: number }).max = 3; });
  assert.throws(() => { (SHEET as SheetQuestion[]).push({ id: "x", question: "Is it so?", max: 2 }); });
});

test("checkScore: all 2s is 20/20; 0, 1 and 2 are summed", () => {
  const s = okScore(SHEET, full());
  assert.equal(s.score, 20);
  assert.equal(s.max, 20);
  assert.equal(s.grader, "Gemini");
  assert.equal(s.writer, "Claude");
  assert.equal(s.lines.length, 10);

  const mixed = okScore(SHEET, full({ [firstId]: 1 }, { [firstId]: "No example in the prompt." }));
  assert.equal(mixed.score, 19);
  assert.equal(mixed.lines[0]!.points, 1);
  assert.equal(mixed.lines[0]!.reason, "No example in the prompt.");
});

test("PROOF 13 does not ship and 14 does", () => {
  const thirteen = okScore(SHEET, scored(13));
  const fourteen = okScore(SHEET, scored(14));
  assert.equal(thirteen.score, 13);
  assert.equal(fourteen.score, 14);
  assert.equal(okShip(thirteen.score).ship, false);
  assert.equal(okShip(fourteen.score).ship, true);
  assert.match(okShip(13).reason, /below 14/);
});

test("PROOF a missing answer is refused, not treated as 0", () => {
  const missing = full();
  delete missing[firstId];
  const r = checkScore(SHEET, missing, "Gemini", "Claude");
  assert.equal(r.ok, false);
  assert.ok(errs(r).some((e) => /no answer/.test(e) && e.includes(firstId)));
  assert.equal("score" in r, false, "a refusal never carries a score");

  for (const empty of [null, undefined, "yes"]) {
    const a = full() as Record<string, unknown>;
    a[firstId] = empty;
    const x = checkScore(SHEET, a, "Gemini", "Claude");
    assert.equal(x.ok, false, String(empty));
    assert.ok(errs(x).some((e) => /no answer/.test(e) || /could not be read/.test(e)));
  }
});

test("checkScore refuses bad answers: outside 0 to 2, unknown id, twice, unreadable reason", () => {
  for (const bad of [-1, 3, 1.5, NaN, Infinity, "2", null]) {
    const a: Record<string, unknown> = full();
    a[firstId] = { points: bad };
    const r = checkScore(SHEET, a, "Gemini", "Claude");
    assert.equal(r.ok, false, String(bad));
    assert.ok(errs(r).some((e) => /outside 0 to 2/.test(e)), String(bad));
  }
  const extra = { ...full(), nope: { points: 2 } };
  assert.ok(errs(checkScore(SHEET, extra, "Gemini", "Claude")).some((e) => /not a question/.test(e)));

  const twice = checkScore(
    SHEET,
    [...SHEET.map((q) => ({ id: q.id, points: 2 })), { id: firstId, points: 2 }],
    "Gemini",
    "Claude",
  );
  assert.equal(twice.ok, false);
  assert.ok(errs(twice).some((e) => /given twice/.test(e)));

  const badReason: Record<string, unknown> = full();
  badReason[firstId] = { points: 0, reason: 42 };
  assert.ok(errs(checkScore(SHEET, badReason, "Gemini", "Claude")).some((e) => /reason/.test(e)));

  assert.ok(errs(checkScore(SHEET, null, "Gemini", "Claude")).some((e) => /could not be read/.test(e)));
});

test("checkScore: a 0 or 1 needs a reason; 2 needs none; a blank or odd reason is judged as text", () => {
  for (const p of [0, 1]) {
    const without = full({ [firstId]: p });
    assert.ok(errs(checkScore(SHEET, without, "Gemini", "Claude")).some((e) => /without a reason/.test(e)), String(p));

    const blank = full({}, { [firstId]: "   " });
    blank[firstId] = { points: p, reason: "   " };
    assert.ok(errs(checkScore(SHEET, blank, "Gemini", "Claude")).some((e) => /without a reason/.test(e)), String(p));

    const withReason = full({ [firstId]: p }, { [firstId]: "Named the gap." });
    assert.equal(okScore(SHEET, withReason).score, 18 + p);
  }
  const two = full();
  two[firstId] = { points: 2 };
  assert.equal(okScore(SHEET, two).score, 20);
  const bare = full();
  bare[firstId] = 2;
  assert.equal(okScore(SHEET, bare).score, 20);
});

test("PROOF the same model as writer and grader is refused; so is the same writer", () => {
  const sameName = checkScore(SHEET, full(), "  Claude ", "claude");
  assert.equal(sameName.ok, false);
  assert.ok(errs(sameName).some((e) => /may not be the writer/.test(e)));

  const sameModel = checkScore(
    SHEET,
    full(),
    { name: "Gemini Agent", model: "Claude-Sonnet-4" },
    { name: "Claude Code", model: "claude sonnet 4" },
  );
  assert.equal(sameModel.ok, false);
  assert.ok(errs(sameModel).some((e) => /same model/.test(e)));

  assert.ok(okScore(SHEET, full(), { name: "Gemini", model: "gemini-2.5-pro" }, { name: "Claude", model: "claude-sonnet-4" }));
  assert.ok(errs(checkScore(SHEET, full(), "", "Claude")).some((e) => /grader/.test(e)));
  assert.ok(errs(checkScore(SHEET, full(), "Gemini", null)).some((e) => /writer/.test(e)));
});

test("checkScore refuses a malformed sheet", () => {
  assert.ok(errs(checkScore(null, full(), "Gemini", "Claude")).some((e) => /could not be read/.test(e)));
  assert.ok(errs(checkScore(SHEET.slice(0, 9), full(), "Gemini", "Claude")).some((e) => /not 10/.test(e)));
  const wrongMax = [{ ...SHEET[0]!, max: 3 }, ...SHEET.slice(1)];
  assert.ok(errs(checkScore(wrongMax, full(), "Gemini", "Claude")).some((e) => /worth 2/.test(e)));
  const dup = [SHEET[0]!, { ...SHEET[1]!, id: SHEET[0]!.id }, ...SHEET.slice(2)];
  assert.ok(errs(checkScore(dup, full(), "Gemini", "Claude")).some((e) => /used twice/.test(e)));
  const noQ = [{ ...SHEET[0]!, question: "No end" }, ...SHEET.slice(1)];
  assert.ok(errs(checkScore(noQ, full(), "Gemini", "Claude")).some((e) => /ending in/.test(e)));
});

test("mayShip: threshold is 14; not lower than saved; no saved score is no baseline yet, not 0", () => {
  assert.equal(okShip(20).ship, true);
  assert.equal(okShip(14).ship, true);
  assert.equal(okShip(13).ship, false);
  assert.equal(okShip(0).ship, false);

  assert.match(okShip(14, undefined).reason, /no baseline yet/);
  assert.match(okShip(14, null).reason, /no baseline yet/);

  assert.equal(okShip(15, 16).ship, false);
  assert.match(okShip(15, 16).reason, /lower than/);
  assert.equal(okShip(15, 15).ship, true);
  assert.equal(okShip(16, 15).ship, true);

  const savedZero = okShip(14, 0);
  assert.equal(savedZero.ship, true);
  assert.doesNotMatch(savedZero.reason, /no baseline yet/, "a saved 0 is a baseline, not the absence of one");
  assert.equal(okShip(13, 5).ship, false, "below 14 never ships, even over a low baseline");
});

test("mayShip refuses an unreadable score or saved score rather than turning it into 0", () => {
  for (const bad of [-1, 21, 13.5, NaN, Infinity, "14", null]) {
    assert.ok(errs(mayShip(bad)).some((e) => /score/.test(e)), String(bad));
  }
  for (const bad of [-1, 21, 14.5, NaN, Infinity, "15", {}]) {
    assert.ok(errs(mayShip(15, bad)).some((e) => /saved score/.test(e)), String(bad));
  }
});

test("baseline: name, text fingerprint, score, grader and date for each prompt", () => {
  const entries = okBaseline([
    { name: "intake", text: "Read the item. Return JSON.", score: 16, grader: "Gemini", date: T0 },
    { name: "brief", text: "Say the outcome first.", score: 14, grader: "Claude", date: T0 + 1 },
  ]);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    name: "intake",
    fingerprint: createHash("sha256").update("Read the item. Return JSON.").digest("hex"),
    score: 16,
    grader: "Gemini",
    date: T0,
    state: "scored",
  });
  assert.equal(entries[1]!.name, "brief");
  assert.notEqual(entries[0]!.fingerprint, entries[1]!.fingerprint);
});

test("PROOF a changed prompt loses its score", () => {
  const before = okBaseline([{ name: "intake", text: "Read the item.", score: 16, grader: "Gemini", date: T0 }])[0]!;
  const after = okBaseline([{ ...before, text: "Read the item, then answer." }]);
  assert.equal(after[0]!.state, "changed since scored");
  assert.equal(after[0]!.score, null);
  assert.equal(after[0]!.fingerprint, createHash("sha256").update("Read the item, then answer.").digest("hex"));
  assert.equal(after[0]!.grader, "Gemini");
  assert.equal(after[0]!.date, T0);
  assert.notEqual(after[0]!.score, 0);
});

test("baseline survives a restart: JSON round-trip and same text keeps the score", () => {
  const first = okBaseline([{ name: "intake", text: "Read the item.", score: 16, grader: "Gemini", date: T0 }]);
  const restart = JSON.parse(JSON.stringify(first)) as BaselineEntry[];
  const again = okBaseline([{ ...restart[0]!, text: "Read the item." }]);
  assert.equal(again[0]!.state, "scored");
  assert.equal(again[0]!.score, 16);
  assert.equal(again[0]!.fingerprint, first[0]!.fingerprint);

  // Whitespace is part of the text: a changed space is a changed prompt.
  const spaced = okBaseline([{ ...restart[0]!, text: "Read the item. " }]);
  assert.equal(spaced[0]!.state, "changed since scored");
  assert.equal(spaced[0]!.score, null);
});

test("baseline: missing score is null and not scored, empty list finds nothing, unreadable list refuses", () => {
  const missing = okBaseline([{ name: "draft", text: "Say the outcome.", grader: "Gemini", date: T0 }]);
  assert.equal(missing[0]!.score, null);
  assert.equal(missing[0]!.grader, "Gemini");
  assert.equal(missing[0]!.date, T0);
  assert.equal(missing[0]!.state, "not scored");
  assert.deepEqual(okBaseline([]), []);
  assert.ok(errs(baseline(null)).some((e) => /could not be read/.test(e)));
  assert.ok(errs(baseline({ name: "x" })).some((e) => /could not be read/.test(e)));
});

test("baseline refuses bad entries and keeps odd names distinct", () => {
  assert.ok(errs(baseline([null])).some((e) => /could not be read/.test(e)));
  assert.ok(errs(baseline([{ name: "", text: "x" }])).some((e) => /no name/.test(e)));
  assert.ok(errs(baseline([{ name: "x" }])).some((e) => /no text/.test(e)));
  assert.ok(errs(baseline([{ name: "x", text: "y", score: 21 }])).some((e) => /score/.test(e)));
  assert.ok(errs(baseline([{ name: "x", text: "y", score: 14.5 }])).some((e) => /score/.test(e)));
  assert.ok(errs(baseline([{ name: "x", text: "y", fingerprint: 42 }])).some((e) => /fingerprint/.test(e)));
  assert.ok(errs(baseline([{ name: "x", text: "y", date: "today" }])).some((e) => /date/.test(e)));

  const odd = '  team\n\t日本語 "😀"  ';
  const entries = okBaseline([
    { name: odd, text: "same", score: 14, grader: "Gemini", date: T0 },
    { name: "other\nname", text: "same", score: 15, grader: "Gemini", date: T0 },
  ]);
  assert.equal(entries[0]!.name, 'team\n\t日本語 "😀"');
  assert.equal(entries[1]!.name, "other\nname");
  assert.equal(entries[0]!.fingerprint, entries[1]!.fingerprint, "fingerprint is of text, not name");
  assert.deepEqual(entries.map((e) => e.score), [14, 15]);
});

test("tricks: model, test and test-again date; past the date is test again; no test is not proven", () => {
  const shown = okTricks(
    [
      { advice: "Put the XML example last.", model: "Claude", test: "20 house prompts", retestAt: T0 + 1000 },
      { advice: "Use a numbered plan.", model: "Gemini", test: "10 research prompts", retestAt: T0 - 1 },
      { advice: "Keep one line per rule.", model: "Grok" },
      { advice: "Drop the 2024 formatting tip.", model: "Claude", test: "   ", retestAt: T0 + 5000 },
    ],
    T0,
  );
  assert.equal(shown[0]!.state, "proven");
  assert.equal(shown[0]!.model, "Claude");
  assert.equal(shown[0]!.test, "20 house prompts");
  assert.equal(shown[0]!.retestAt, T0 + 1000);
  assert.equal(shown[1]!.state, "test again");
  assert.equal(shown[2]!.state, "not proven");
  assert.equal(shown[2]!.test, null);
  assert.equal(shown[2]!.retestAt, null);
  assert.equal(shown[3]!.state, "not proven");
});

test("tricks: the clock at the edge of the date; test again with no date; empty list", () => {
  const row = { advice: "Leave the steps open.", model: "Claude", test: "ran twice", retestAt: T0 };
  assert.equal(okTricks([row], T0 - 1)[0]!.state, "proven");
  assert.equal(okTricks([row], T0)[0]!.state, "proven", "the date itself is not past yet");
  assert.equal(okTricks([row], T0 + 1)[0]!.state, "test again");

  const noDate = okTricks([{ advice: "Name the limits.", model: "Grok", test: "one run" }]);
  assert.equal(noDate[0]!.state, "test again");
  assert.equal(noDate[0]!.retestAt, null);

  assert.deepEqual(okTricks([]), []);
});

test("tricks refuses unreadable input, bad clock and bad rows; odd model names are kept", () => {
  assert.ok(errs(tricks(null, T0)).some((e) => /could not be read/.test(e)));
  assert.ok(errs(tricks([], null)).some((e) => /not on record/.test(e)));
  assert.ok(errs(tricks([], NaN)).some((e) => /not on record/.test(e)));
  assert.ok(errs(tricks([], "1000")).some((e) => /not on record/.test(e)));

  assert.ok(errs(tricks([null], T0)).some((e) => /could not be read/.test(e)));
  assert.ok(errs(tricks([{ model: "Claude", test: "x", retestAt: T0 }], T0)).some((e) => /no advice/.test(e)));
  assert.ok(errs(tricks([{ advice: "x", test: "x", retestAt: T0 }], T0)).some((e) => /no model/.test(e)));
  assert.ok(errs(tricks([{ advice: "x", model: "Claude", test: 7 }], T0)).some((e) => /test/.test(e)));
  assert.ok(errs(tricks([{ advice: "x", model: "Claude", test: "ran", retestAt: NaN }], T0)).some((e) => /date/.test(e)));

  const odd = okTricks([{ advice: "x", model: '  model\n"日本" 😀  ', test: "t", retestAt: T0 + 1 }], T0);
  assert.equal(odd[0]!.model, 'model\n"日本" 😀');
});

test("baseline refuses two prompts with one name: nobody could tell whose score it is", () => {
  const r = baseline([{ name: "Plan", text: "a", score: 15 }, { name: " plan ", text: "b", score: 3 }]);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.errors.join(), /used twice/);
});
