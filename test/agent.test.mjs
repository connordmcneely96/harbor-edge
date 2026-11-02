// Unit tests for the chat command parsers in src/agent.ts (node:test).
// Run: npm test
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { cardIntent, command, repoCommand } from "../src/agent.ts";

const SELF = "LLD Agent";
const MENTION = "[@LLD Agent](#member:m_123)";

describe("command", () => {
  test("bare commands", () => {
    assert.equal(command("pause"), "pause");
    assert.equal(command("resume"), "resume");
    assert.equal(command("status"), "status");
  });

  test("run intake variants", () => {
    for (const body of ["run", "run intake", "intake", "intake run", "Run intake now!"]) {
      assert.equal(command(body), "run", body);
    }
  });

  test("ignores the mention, a stray name word, case, punctuation and filler words", () => {
    assert.equal(command(`${MENTION} pause`, SELF), "pause");
    assert.equal(command(`${MENTION} Agent status`, SELF), "status");
    assert.equal(command("@LLD Agent pause please", SELF), "pause");
    assert.equal(command("Harbor RESUME."), "resume");
  });

  test("only a message that is just the command counts", () => {
    assert.equal(command("please pause the intake for a bit"), null);
    assert.equal(command("what is the status of card 12?"), null);
    assert.equal(command(""), null);
    assert.equal(command(`${MENTION} hello`, SELF), null);
  });
});

describe("repoCommand", () => {
  test("repos listing", () => {
    assert.deepEqual(repoCommand("repos"), { kind: "repos" });
    assert.deepEqual(repoCommand(`${MENTION} Agent list repos?`, SELF), { kind: "repos" });
  });

  test("approve / dispatch / go keep the ID as typed", () => {
    assert.deepEqual(repoCommand("approve 1a2b3c4d…9f8e7d"), { kind: "approve", id: "1a2b3c4d…9f8e7d" });
    assert.deepEqual(repoCommand("dispatch abc123."), { kind: "approve", id: "abc123" });
    assert.deepEqual(repoCommand(`${MENTION} go \`abc123\``, SELF), { kind: "approve", id: "abc123" });
  });

  test("target and build … in …", () => {
    assert.deepEqual(repoCommand("target abc123 harbor-edge"), { kind: "target", id: "abc123", repo: "harbor-edge" });
    assert.deepEqual(repoCommand("build abc123 in owner/repo.js"), { kind: "target", id: "abc123", repo: "owner/repo.js" });
    assert.deepEqual(repoCommand("please target abc123 to harbor-edge!"), { kind: "target", id: "abc123", repo: "harbor-edge" });
  });

  test("whole-word 'harbor' is dropped but a repo named harbor-edge survives", () => {
    assert.deepEqual(repoCommand("harbor target abc123 on harbor-edge"), { kind: "target", id: "abc123", repo: "harbor-edge" });
  });

  test("anything else is null", () => {
    assert.equal(repoCommand("pause"), null);
    assert.equal(repoCommand("approve"), null);
    assert.equal(repoCommand("target abc123"), null);
    assert.equal(repoCommand("tell me about repos"), null);
  });

  test("an unknown multi-word repo still parses (the allowlist refuses it with a list of choices)", () => {
    assert.deepEqual(repoCommand("target abc123 some repo"), { kind: "target", id: "abc123", repo: "some" });
  });

  test("a spaced repo name keeps every word: 'harbor edge' → harbor-edge", () => {
    assert.deepEqual(repoCommand("target abc123 harbor edge"), { kind: "target", id: "abc123", repo: "harbor-edge" });
    assert.deepEqual(repoCommand("harbor build abc123 in the harbor edge repo"), { kind: "target", id: "abc123", repo: "harbor-edge" });
  });
});

describe("cardIntent", () => {
  test("skip", () => {
    for (const body of ["skip this", "skip it", "Please skip this one.", "skip this card!"]) {
      assert.deepEqual(cardIntent(body), { kind: "skip" }, body);
    }
  });

  test("build without a repo", () => {
    for (const body of ["ship it", "build this", "approve this card", "go ahead and dispatch it", "let's ship this one!"]) {
      assert.deepEqual(cardIntent(body), { kind: "build" }, body);
    }
  });

  test("build with a repo; spaces become dashes and 'the … repo' is dropped", () => {
    assert.deepEqual(cardIntent("build this in harbor edge"), { kind: "build", repo: "harbor-edge" });
    assert.deepEqual(cardIntent("ship it to the harbor-edge repo."), { kind: "build", repo: "harbor-edge" });
    assert.deepEqual(cardIntent(`${MENTION} Agent build this into owner/repo`, SELF), { kind: "build", repo: "owner/repo" });
  });

  test("anything else is null", () => {
    assert.equal(cardIntent("build the thing tomorrow"), null);
    assert.equal(cardIntent("don't skip this"), null);
    assert.equal(cardIntent("pause"), null);
    assert.equal(cardIntent(""), null);
  });
});
