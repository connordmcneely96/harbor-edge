// Unit tests for the chat command parsers in src/agent.ts (node:test).
// Run: npm test
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { EVERYAPP_CLI_VERSION, HUME_SKILL, audioDecisions, buildHumeRequest, cardIntent, command, everyappCommand, parseHumeQuestions, repoCommand, spaceCommand } from "../src/agent.ts";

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

describe("everyappCommand (GOAL #69)", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  test("the agent's version is the one pinned in package.json", () => {
    assert.equal(EVERYAPP_CLI_VERSION, pkg.config.everyappCli);
  });

  test("everyapp --version reports the pinned version", () => {
    const reply = everyappCommand(`${MENTION} everyapp --version`, SELF);
    assert.ok(reply?.includes(pkg.config.everyappCli), reply ?? "null");
    assert.equal(everyappCommand("`everyapp -v`"), reply);
  });

  test("help, unknown, and non-commands", () => {
    assert.match(everyappCommand("everyapp") ?? "", /--version/);
    assert.match(everyappCommand("everyapp deploy") ?? "", /unknown command "deploy"/);
    assert.equal(everyappCommand("what is everyapp?"), null);
    assert.equal(everyappCommand("pause"), null);
  });

  test("npm run everyapp -- --version prints the package.json version", () => {
    const out = execFileSync(process.execPath, ["scripts/everyapp.mjs", "--version"], { encoding: "utf8" });
    assert.equal(out.trim(), `everyapp ${pkg.config.everyappCli}`);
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

  test("reassign <taskId> <engine> (640I / claim within lanes)", () => {
    assert.deepEqual(repoCommand("reassign sprint:2026-W51:S6:1:research claude"), {
      kind: "reassign",
      taskId: "sprint:2026-W51:S6:1:research",
      engine: "claude",
    });
    assert.deepEqual(repoCommand("give idea:1:scout to grok"), {
      kind: "reassign",
      taskId: "idea:1:scout",
      engine: "grok",
    });
    assert.deepEqual(repoCommand(`${MENTION} Agent reassign \`x:code\` gemini`, SELF), {
      kind: "reassign",
      taskId: "x:code",
      engine: "gemini",
    });
  });

  test("reassign needs a real task ID: ordinary talk is not a command", () => {
    assert.equal(repoCommand("give this to grok"), null);
    assert.equal(repoCommand("hand it claude"), null);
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

// ── Hume Audio Decisions ────────────────────────────────────────────────────

const ENV = { HUME_API_KEY: "hume-test", HARBOR_INTERNAL_KEY: "internal" };
const CHOICE = JSON.stringify({ type: "choice", options: ["A", "B"] });
const wav = () => new Blob([new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4])], { type: "audio/wav" });

function call(fields, { auth = "Bearer internal", method = "POST" } = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) v instanceof Blob ? form.append(k, v, "test.wav") : form.append(k, v);
  const headers = auth ? { authorization: auth } : {};
  return new Request("https://example.com/audio-decisions", method === "POST" ? { method, headers, body: form } : { method, headers });
}

describe("parseHumeQuestions", () => {
  test("accepts one question, a list, or {questions: [...]}", () => {
    assert.deepEqual(parseHumeQuestions(CHOICE), { ok: true, questions: [{ type: "choice", options: ["A", "B"] }] });
    const two = parseHumeQuestions(JSON.stringify([{ type: "score" }, { type: "span" }]));
    assert.equal(two.ok && two.questions.length, 2);
    const wrapped = parseHumeQuestions(JSON.stringify({ questions: [{ type: "noul" }] }));
    assert.equal(wrapped.ok && wrapped.questions[0].type, "noul");
  });

  test("keeps extra fields (criteria etc.) untouched", () => {
    const r = parseHumeQuestions(JSON.stringify({ type: "score", criteria: "how calm", min: 0 }));
    assert.deepEqual(r.ok && r.questions[0], { type: "score", criteria: "how calm", min: 0 });
  });

  test("rejects bad input", () => {
    for (const raw of ["not json", "[]", "null", "[1]", JSON.stringify({ type: "yesno" }), JSON.stringify({ type: "choice", options: ["A"] }), JSON.stringify({ type: "choice" })]) {
      assert.equal(parseHumeQuestions(raw).ok, false, raw);
    }
  });
});

describe("buildHumeRequest", () => {
  test("multipart/form-data with questions JSON + audio file, key in header", async () => {
    const req = buildHumeRequest([{ type: "choice", options: ["A", "B"] }], wav(), "k", "test.wav");
    assert.equal(req.method, "POST");
    assert.equal(req.url, HUME_SKILL.endpoint);
    assert.equal(req.headers.get(HUME_SKILL.authHeader), "k");
    assert.match(req.headers.get("content-type"), /^multipart\/form-data; boundary=/);
    const form = await req.formData();
    assert.deepEqual(JSON.parse(form.get("questions")), { type: "choice", options: ["A", "B"] });
    const audio = form.get("audio");
    assert.ok(audio instanceof Blob);
    assert.equal(audio.name, "test.wav");
    assert.equal(audio.size, 8);
  });

  test("several questions go as a JSON array", async () => {
    const form = await buildHumeRequest([{ type: "score" }, { type: "span" }], wav(), "k").formData();
    assert.equal(JSON.parse(form.get("questions")).length, 2);
  });
});

describe("audioDecisions (POST /audio-decisions)", () => {
  test("forwards a valid request to Hume and returns Hume's response untouched", async () => {
    let sent;
    const hume = new Response(JSON.stringify({ answers: [{ choice: "A", probability: 0.9 }] }), { status: 200 });
    const res = await audioDecisions(call({ questions: CHOICE, audio: wav() }), ENV, async (req) => ((sent = req), hume));
    assert.equal(res, hume);
    assert.equal(sent.url, HUME_SKILL.endpoint);
    assert.equal(sent.headers.get("x-hume-api-key"), "hume-test");
    assert.equal(sent.headers.get("authorization"), null, "the internal key never goes to Hume");
    const form = await sent.formData();
    assert.deepEqual(JSON.parse(form.get("questions")), { type: "choice", options: ["A", "B"] });
    assert.equal(form.get("audio").name, "test.wav");
  });

  test("hidden without the internal key; never calls Hume", async () => {
    const never = async () => assert.fail("should not call Hume");
    assert.equal((await audioDecisions(call({ questions: CHOICE, audio: wav() }, { auth: null }), ENV, never)).status, 404);
    assert.equal((await audioDecisions(call({ questions: CHOICE, audio: wav() }, { auth: "Bearer wrong" }), ENV, never)).status, 404);
    assert.equal((await audioDecisions(call({ questions: CHOICE, audio: wav() }), { HUME_API_KEY: "x" }, never)).status, 404);
  });

  test("clear errors for off, wrong method and bad forms", async () => {
    const never = async () => assert.fail("should not call Hume");
    assert.equal((await audioDecisions(call({ questions: CHOICE, audio: wav() }), { HARBOR_INTERNAL_KEY: "internal" }, never)).status, 503);
    assert.equal((await audioDecisions(call({}, { method: "GET" }), ENV, never)).status, 405);
    const json = new Request("https://example.com/audio-decisions", { method: "POST", headers: { authorization: "Bearer internal", "content-type": "application/json" }, body: "{}" });
    assert.equal((await audioDecisions(json, ENV, never)).status, 415);
    assert.equal((await audioDecisions(call({ audio: wav() }), ENV, never)).status, 400);
    assert.equal((await audioDecisions(call({ questions: CHOICE }), ENV, never)).status, 400);
    assert.equal((await audioDecisions(call({ questions: CHOICE, audio: "text" }), ENV, never)).status, 400);
    assert.equal((await audioDecisions(call({ questions: CHOICE, audio: new Blob([]) }), ENV, never)).status, 400);
    const bad = await audioDecisions(call({ questions: '{"type":"choice","options":["A"]}', audio: wav() }), ENV, never);
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /choice needs at least 2/);
  });

  test("502 when Hume can't be reached", async () => {
    const res = await audioDecisions(call({ questions: CHOICE, audio: wav() }), ENV, async () => { throw new Error("offline"); });
    assert.equal(res.status, 502);
  });
});

describe("spaceCommand (runway 20, part 2)", () => {
  test("the three commands, with the mention and a stray name word", () => {
    assert.deepEqual(spaceCommand(`${MENTION} remember here: ship Friday`, SELF), { kind: "remember", text: "ship Friday" });
    assert.deepEqual(spaceCommand(`${MENTION} Agent what do you know here`, SELF), { kind: "know" });
    assert.deepEqual(spaceCommand("@LLD Agent forget n7", SELF), { kind: "forget", id: "n7" });
  });
  test("other talk and other commands are not taken", () => {
    for (const b of ["", `${MENTION} forget it`, `${MENTION} remember to buy milk`, `${MENTION} status`, `${MENTION} repos`, "approve H-ABC123"]) assert.equal(spaceCommand(b, SELF), null, b);
    assert.equal(repoCommand(`${MENTION} remember here: skip H-ABC123`, SELF), null); // the note's words are never another command
  });
});
