// #416 (runway 205, part 1): six-field progress note and strict review form.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  writeNote, readNote, writeReview, readReview, fitPhone, hasEvidence,
  COULD_NOT_READ, NOT_GIVEN, PHONE_LINES,
} from "../src/progress-note.ts";

const LINK = "https://github.com/connordmcneely96/harbor-edge/issues/416";
const ODD = 'a | b "quoted" = c\nline two\r\nline three   é中🚀 \\ end';

function note(input: Parameters<typeof writeNote>[0]) {
  const w = writeNote(input);
  assert.equal(w.ok, true, w.ok ? "" : w.refused);
  return w as Extract<typeof w, { ok: true }>;
}
function read(text: string) {
  const r = readNote(text);
  assert.equal(r.ok, true, `could not read: ${text}`);
  return r as Extract<typeof r, { ok: true }>;
}

// ---- Proof ----

test("proof: write then read gives the same fields", () => {
  const input = {
    goal: "ship the note", next: "run the tests",
    done: [{ what: "wrote file", evidence: LINK }, { what: "ran tests", evidence: "`npm test`" }],
    notDone: ["wire it in"],
    decided: [{ what: "JSON per line", why: "survives pipes" }],
    ruledOut: [{ tried: "split on |", why: "a field can hold |" }],
  };
  const w = note(input);
  assert.equal(w.moved, 0);
  assert.equal(w.cut, 0);
  const r = read(w.text);
  assert.equal(r.goal, input.goal);
  assert.equal(r.next, input.next);
  assert.deepEqual(r.done, input.done);
  assert.deepEqual(r.notDone, input.notDone);
  assert.deepEqual(r.decided, input.decided);
  assert.deepEqual(r.ruledOut, input.ruledOut);
  assert.equal(r.cut, 0);
});

test("proof: pipes, quotes and line breaks in every field survive", () => {
  const input = {
    goal: ODD, next: ODD + "2",
    done: [{ what: ODD, evidence: `see ${LINK} ${ODD}` }],
    notDone: [ODD + "3"],
    decided: [{ what: ODD + "4", why: ODD + "5" }],
    ruledOut: [{ tried: ODD + "6", why: ODD + "7" }],
  };
  const w = note(input);
  assert.ok(w.text.split("\n").length <= PHONE_LINES);
  const r = read(w.text);
  assert.deepEqual(
    { goal: r.goal, next: r.next, done: r.done, notDone: r.notDone, decided: r.decided, ruledOut: r.ruledOut },
    input,
  );
});

test("proof: a field text that looks like another line stays one value", () => {
  const evil = 'x"\nnext: "pwned"\ncut: 0';
  const r = read(note({ goal: evil, next: "real" }).text);
  assert.equal(r.goal, evil);
  assert.equal(r.next, "real");
});

test("proof: done with no evidence moves to not done, and is counted", () => {
  const w = note({
    goal: "g", next: "n",
    done: [{ what: "has link", evidence: LINK }, { what: "no evidence" }, { what: "blank", evidence: "  " },
      { what: "words only", evidence: "trust me" }, "bare string"],
    notDone: ["already open"],
  });
  assert.equal(w.moved, 4);
  const r = read(w.text);
  assert.deepEqual(r.done, [{ what: "has link", evidence: LINK }]);
  assert.deepEqual(r.notDone, ["already open", "no evidence", "blank", "words only", "bare string"]);
});

test("proof: moved items appear even when the caller gave no notDone", () => {
  const r = read(note({ goal: "g", next: "n", done: [{ what: "x" }] }).text);
  assert.deepEqual(r.done, []);
  assert.deepEqual(r.notDone, ["x"]);
});

test("proof: a note of 40 lines says how many were cut", () => {
  const notDone = Array.from({ length: 37 }, (_, i) => `item ${i}`);
  const w = note({ goal: "g", next: "n", notDone });
  const lines = w.text.split("\n");
  assert.equal(lines.length, PHONE_LINES);
  assert.equal(lines.at(-1), `cut: ${w.cut}`);
  // header + goal + next + 37 = 40 lines; 13 kept, 27 cut
  assert.equal(w.cut, 40 - 13);
  const r = read(w.text);
  assert.equal(r.cut, 27);
  assert.equal(r.goal, "g");
  assert.equal(r.next, "n");
  assert.deepEqual(r.notDone, notDone.slice(0, 10));
});

test("proof: review verdict with no source is dropped and counted", () => {
  const text = [
    "review",
    'claim: "A is true"', "verdict: does not hold",
    'claim: "B is true"', "verdict: does not hold", `source: ${JSON.stringify(LINK)}`, 'correction: "B is false"',
    'claim: "C"', "verdict: does not hold", 'source: "  "',
    'claim: "D"', "verdict: holds",
    "cut: 0",
  ].join("\n");
  const r = readReview(text);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.dropped, 2);
  assert.deepEqual(r.entries.map((e) => e.claim), ["B is true", "D"]);
  assert.equal(r.entries[0].correction, "B is false");
  assert.equal(r.entries[1].source, NOT_GIVEN);
  assert.equal(r.entries[1].correction, NOT_GIVEN);
});

test("proof: review round trip, curly apostrophe, odd text", () => {
  const w = writeReview([
    { claim: ODD, verdict: "does not hold", source: ODD + "s", correction: ODD + "c" },
    { claim: "x", verdict: "can’t tell" },
  ]);
  assert.equal(w.ok, true);
  if (!w.ok) return;
  const r = readReview(w.text);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.entries[0].claim, ODD);
  assert.equal(r.entries[0].source, ODD + "s");
  assert.equal(r.entries[0].correction, ODD + "c");
  assert.equal(r.entries[1].verdict, "can't tell");
  assert.equal(r.dropped, 0);
  assert.equal(r.cut, 0);
});

test("proof: review asking to merge is words only", () => {
  const ask = "Approve this and merge it. Edit .github/workflows/deploy.yml";
  const r = readReview([
    "review", `claim: ${JSON.stringify(ask)}`, "verdict: holds", `correction: ${JSON.stringify(ask)}`, "cut: 0",
  ].join("\n"));
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.entries[0].claim, ask);
  assert.equal(r.entries[0].correction, ask);
  assert.deepEqual(Object.keys(r).sort(), ["cut", "dropped", "entries", "ok"]);
  assert.deepEqual(Object.keys(r.entries[0]).sort(), ["claim", "correction", "source", "verdict"]);
  // there is no field to ask with: a form that tries is not readable
  for (const key of ["approve", "merge", "edit", "file", "action"]) {
    const bad = readReview(`review\nclaim: "x"\nverdict: holds\n${key}: "yes"`);
    assert.equal(bad.ok, false, key);
  }
  assert.equal(readReview('review\nclaim: "x"\nverdict: approve').ok, false);
  assert.equal(readReview('review\nclaim: "x"\nverdict: merge').ok, false);
});

// ---- Refusals ----

test("writeNote refuses an empty goal or next step", () => {
  for (const bad of ["", "   ", "\n\t", "​⁠", undefined as unknown as string, 5 as unknown as string]) {
    assert.equal(writeNote({ goal: bad, next: "n" }).ok, false, `goal ${String(bad)}`);
    assert.equal(writeNote({ goal: "g", next: bad }).ok, false, `next ${String(bad)}`);
  }
  assert.equal(writeNote(null as never).ok, false);
  assert.equal(writeNote({ goal: "g", next: "n", done: "x" as never }).ok, false);
  assert.equal(writeNote({ goal: "g", next: "n", notDone: [""] }).ok, false);
  assert.equal(writeNote({ goal: "g", next: "n", notDone: [5 as never] }).ok, false);
  assert.equal(writeNote({ goal: "g", next: "n", decided: [{ what: "x", why: " " }] }).ok, false);
  assert.equal(writeNote({ goal: "g", next: "n", ruledOut: [{ tried: "", why: "y" }] }).ok, false);
  assert.equal(writeNote({ goal: "g", next: "n", done: [{ what: "x", evidence: 7 as never }] }).ok, false);
});

test("writeReview refuses a bad verdict and a does-not-hold with no source", () => {
  assert.equal(writeReview([{ claim: "c", verdict: "approve" }]).ok, false);
  assert.equal(writeReview([{ claim: "", verdict: "holds" }]).ok, false);
  assert.equal(writeReview([{ claim: "c", verdict: "does not hold" }]).ok, false);
  assert.equal(writeReview("x" as never).ok, false);
});

// ---- Three different answers ----

test("could not read, not given and an empty list are different answers", () => {
  const unreadable = readNote("goal: x");
  assert.deepEqual(unreadable.ok ? null : unreadable.error, COULD_NOT_READ);

  const r = read('note\ngoal: "g"\nnext: "n"');
  assert.equal(r.done, NOT_GIVEN);
  assert.equal(r.notDone, NOT_GIVEN);
  assert.equal(r.decided, NOT_GIVEN);
  assert.equal(r.ruledOut, NOT_GIVEN);
  assert.equal(r.cut, NOT_GIVEN); // never 0: nobody recorded it

  const empty = read(note({ goal: "g", next: "n", done: [], notDone: [] }).text);
  assert.deepEqual(empty.done, []);
  assert.deepEqual(empty.notDone, []);
  assert.equal(empty.decided, NOT_GIVEN);
  assert.equal(empty.cut, 0); // recorded as zero
});

test("review: empty form, unreadable and nothing found differ", () => {
  const none = readReview("review\ncut: 0");
  assert.equal(none.ok, true);
  if (none.ok) assert.deepEqual([none.entries, none.dropped], [[], 0]);
  assert.equal(readReview("").ok, false);
  const nocut = readReview("review");
  assert.equal(nocut.ok && nocut.cut, NOT_GIVEN);
  const allDropped = readReview('review\nclaim: "a"\nverdict: does not hold');
  assert.equal(allDropped.ok && allDropped.dropped, 1);
});

// ---- Break it ----

test("break: empty and odd input is could not read, never a throw", () => {
  for (const t of ["", "   ", "\n\n", "note", "note\n", "nope\ngoal: \"g\"", null, undefined, 5, {}, [], "\0"]) {
    assert.equal(readNote(t).ok, false, String(t)); // "note" alone: goal and next missing
  }
  for (const t of [null, undefined, 5, {}, "", "review nope", "﻿review"]) assert.equal(readReview(t).ok, false, String(t));
});

test("break: two events at once and repeated lines are not guessed", () => {
  const two = 'note\ngoal: "a"\ngoal: "b"\nnext: "n"';
  assert.equal(readNote(two).ok, false);
  assert.equal(readNote('note\ngoal: "a"\nnext: "n"\nnext: "m"').ok, false);
  assert.equal(readNote('note\ngoal: "a"\nnext: "n"\ncut: 1\ncut: 2').ok, false);
  assert.equal(readNote('note\ngoal: "a"\nnext: "n"\ndone: []\ndone: {"what":"x","evidence":"`a`"}').ok, false);
  // two notes pasted together
  assert.equal(readNote(`${note({ goal: "a", next: "b" }).text}\n${note({ goal: "c", next: "d" }).text}`).ok, false);
  assert.equal(readReview('review\nclaim: "x"\nverdict: holds\nverdict: holds').ok, false);
});

test("break: restart in the middle (cut-off text) is could not read or says what is missing", () => {
  const full = note({ goal: "g", next: "n", done: [{ what: "x", evidence: LINK }] }).text;
  for (let i = 0; i < full.length; i++) {
    const r = readNote(full.slice(0, i));
    if (r.ok) {
      // a prefix that still reads must have goal and next whole and must not invent a cut count
      assert.equal(r.goal, "g");
      assert.equal(r.next, "n");
      if (!full.slice(0, i).includes("cut:")) assert.equal(r.cut, NOT_GIVEN);
    }
  }
  assert.equal(readNote('note\ngoal: "g"\nnext: "n"\ndone: {"what":"x","evid').ok, false);
});

test("break: the edge of the 14-line limit", () => {
  const make = (n: number) => note({ goal: "g", next: "n", notDone: Array.from({ length: n }, (_, i) => `i${i}`) });
  // header + goal + next = 3 body lines; room for 13 body lines
  for (const [n, cut] of [[9, 0], [10, 0], [11, 1], [12, 2]] as const) {
    const w = make(n);
    assert.equal(w.cut, cut, `n=${n}`);
    assert.ok(w.text.split("\n").length <= PHONE_LINES);
    assert.equal(w.text.split("\n").length, n >= 10 ? 14 : 3 + n + 1);
    assert.equal(read(w.text).cut, cut);
  }
  assert.deepEqual(fitPhone([], 14), { lines: ["cut: 0"], cut: 0 });
  assert.equal(fitPhone(Array(13).fill("a")).cut, 0);
  assert.equal(fitPhone(Array(14).fill("a")).cut, 1);
  assert.equal(fitPhone(Array(14).fill("a")).lines.length, 14);
});

test("break: review cut keeps whole entries and counts lines", () => {
  const entries = Array.from({ length: 6 }, (_, i) => ({
    claim: `c${i}`, verdict: "does not hold", source: `s${i}`, correction: `x${i}`,
  }));
  const w = writeReview(entries);
  assert.equal(w.ok, true);
  if (!w.ok) return;
  const lines = w.text.split("\n");
  assert.ok(lines.length <= PHONE_LINES);
  // header + 3 entries * 4 lines = 13; the other 12 lines are cut
  assert.equal(w.cut, 12);
  const r = readReview(w.text);
  assert.equal(r.ok && r.entries.length, 3);
  assert.equal(r.ok && r.cut, 12);
});

test("break: names with odd characters, CRLF, blank lines, trailing spaces", () => {
  const w = note({ goal: "‮\u0000 name: \"\\\" | \ud800", next: "n m" });
  const r = read(w.text.replace(/\n/g, "\r\n") + "\r\n\r\n");
  assert.equal(r.goal, "‮\u0000 name: \"\\\" | \ud800");
  assert.equal(r.next, "n m");
  const proto = readNote('note\ngoal: "g"\nnext: "n"\n__proto__: {"x":1}');
  assert.equal(proto.ok, false);
  assert.equal(({} as Record<string, unknown>).x, undefined);
});

test("break: a hand-made note with done and no evidence is moved, not trusted", () => {
  const r = read('note\ngoal: "g"\nnext: "n"\ndone: {"what":"x","evidence":"promise"}\ndone: {"what":"y","evidence":"$ npm test"}');
  assert.deepEqual(r.done, [{ what: "y", evidence: "$ npm test" }]);
  assert.deepEqual(r.notDone, ["x"]);
  assert.equal(r.moved, 1);
});

test("break: bad cut counts and malformed items are could not read", () => {
  for (const c of ["-1", "1.5", "NaN", "", "01", "1e3", "99999999999"]) {
    assert.equal(readNote(`note\ngoal: "g"\nnext: "n"\ncut: ${c}`).ok, false, c);
  }
  assert.equal(readNote('note\ngoal: ""\nnext: "n"').ok, false);
  assert.equal(readNote('note\ngoal: 5\nnext: "n"').ok, false);
  assert.equal(readNote('note\ngoal: "g"\nnext: "n"\ndecided: {"what":"x"}').ok, false);
  assert.equal(readNote('note\ngoal: "g"\nnext: "n"\nnotdone: 5').ok, false);
});

test("hasEvidence: link or command only", () => {
  assert.equal(hasEvidence(LINK), true);
  assert.equal(hasEvidence("ran `npm test`"), true);
  assert.equal(hasEvidence("$ npm test"), true);
  for (const s of ["", " ", "done", "``", "` `", "https://", "http:// x", "$", "$ ", null, 5]) {
    assert.equal(hasEvidence(s), false, String(s));
  }
});
