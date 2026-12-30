// 638F: the LLD Agent acts on typed instructions in a card's thread, not only on buttons.
// Runs the real IntakeBrain against a real SQLite table (node:sqlite); only GitHub and Rowboat are faked.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { checkReading, describeReading, instructionIntent, soundsLikeAction } from "../../src/agent.ts";
import { IntakeBrain } from "../../src/intake.ts";

const SELF = "LLD Agent";
const NEXUS = "o/Nexus-Prime-AI-OS";
const EDGE = "o/harbor-edge";

describe("instructionIntent: Connor's own words from 3 Nov", () => {
  test("“apply this to both” is a build in every repo", () => {
    assert.deepEqual(instructionIntent("@LLD Agent I want this build to be applied to both Nexus-Prime-AI-OS and harbor-edge", SELF), {
      kind: "build", all: true, now: false, text: "I want this build to be applied to both Nexus-Prime-AI-OS and harbor-edge",
    });
  });
  test("“give spec draft and card to approve for both” asks for specs in both", () => {
    const i = instructionIntent("@LLD Agent Will you give spec draft and card to approve for both", SELF);
    assert.equal(i?.kind, "build");
    assert.equal(i?.kind === "build" && i.all, true);
  });
  test("“I want them built now. This is now priority” builds now", () => {
    const i = instructionIntent("@LLD Agent I want them built now. This is now priority", SELF);
    assert.equal(i?.kind, "build");
    assert.equal(i?.kind === "build" && i.now, true);
  });
  test("approvals", () => {
    for (const b of ["approve", "Approve it", "yes approve both", "looks good", "lgtm", "go ahead", "ship it"]) assert.equal(instructionIntent(b)?.kind, "approve", b);
    assert.equal((instructionIntent("approve both") as { all: boolean }).all, true);
    assert.equal((instructionIntent("approve") as { all: boolean }).all, false);
  });
  test("questions, holds and chat are left to conversation", () => {
    for (const b of ["should we build this in both?", "don't build this yet", "wait on the build", "what does this build do?", "nice work", ""]) assert.equal(instructionIntent(b), null, b);
  });
  test("skip and revise still work", () => {
    assert.deepEqual(instructionIntent("skip this"), { kind: "skip" });
    assert.deepEqual(instructionIntent("revise: only the CLI wrapper, no WASM"), { kind: "revise", feedback: "only the CLI wrapper, no WASM" });
  });
  test("an action request that didn't parse is caught, so the model never improvises one", () => {
    assert.equal(soundsLikeAction("move this into the sprint backlog and notify the leads"), true);
    assert.equal(soundsLikeAction("summarise this thread"), false);
  });
});

// ── a real thread, end to end ────────────────────────────────────────────────
function makeBrain() {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...args: unknown[]) => {
        const st = db.prepare(q);
        if (/^\s*(SELECT|WITH)\b/i.test(q)) return { toArray: () => st.all(...(args as never[])) };
        st.run(...(args as never[]));
        return { toArray: () => [] };
      } },
      list: async ({ prefix = "" }: { prefix?: string } = {}) => new Map([...kv].filter(([k]) => k.startsWith(prefix))), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v),
      delete: async (k: string) => void kv.delete(k), setAlarm: async () => {},
    },
  };
  const env = { INTAKE_GH_REPO: NEXUS, BUILD_REPOS: EDGE, INTAKE_GH_TOKEN: "t", AGENT_KEY: "k", AGENT_ORG: "lld-team" };
  const brain = new IntakeBrain(ctx as never, env as never) as unknown as Record<string, unknown> & IntakeBrain;
  const issues: { repo: string; title: string; body: string }[] = [];
  const said: string[] = [];
  Object.assign(brain, {
    gh: async (method: string, path: string, body?: { title: string; body: string }) => {
      if (method === "POST" && /\/issues$/.test(path)) {
        const repo = path.split("/").slice(2, 4).join("/");
        issues.push({ repo, title: body!.title, body: body!.body });
        return { number: 100 + issues.length, html_url: `https://github.com/${repo}/issues/${100 + issues.length}` };
      }
      return [];
    },
    harbor: async () => ({ message: { id: `m${said.length}` }, members: [], member: { id: "agent" } }),
    say: async (_s: string, _r: string, text: string) => void said.push(text),
  });
  const spec = {
    title: "Integrate Craft Anything", kind: "feature", lane: "engine", priority: "P1", session: "S8", node_ids: [], effort: "M",
    description: "Add a minimal Craft Anything CLI wrapper.", reuse: "build", source: "https://github.com/storytold/craft-anything",
    acceptance: ["`npm run check` exits 0 with the new node in nodes.yaml", "`npm test` passes test/craft-anything.test.ts with a mocked CLI call"],
    evidence: ["Output of npm test"],
  };
  db.prepare("INSERT INTO items (id, source, url, title, author, created_at, status, priority, card, spec, space_id, root_id, message_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("url:https://github.com/storytold/craft-anything", "web", spec.source, "Craft Anything", "github.com", Date.now(), "posted", "P1", "{}", JSON.stringify(spec), "team", "root1", "card1");
  return { brain, issues, said, db };
}

describe("threadInstruction (638F)", () => {
  test("“both” drafts a spec per repo, then “now” files one issue in each", async () => {
    const { brain, issues, db } = makeBrain();
    const both = await brain.threadInstruction("root1", { kind: "build", all: true, now: false, text: "apply this to both" }, "Connor", "member_connor");
    assert.match(both, /📝 Nexus-Prime-AI-OS: spec drafted/);
    assert.match(both, /📝 harbor-edge: spec drafted/);
    assert.equal(issues.length, 0, "nothing is filed before approval");

    const now = await brain.threadInstruction("root1", { kind: "build", all: false, now: true, text: "I want them built now" }, "Connor", "member_connor");
    assert.match(now, /📌 Nexus-Prime-AI-OS: filed as issue #101/);
    assert.match(now, /📌 harbor-edge: filed as issue #102/);
    assert.deepEqual(issues.map((i) => i.repo), [NEXUS, EDGE]);
    for (const i of issues) {
      const contract = JSON.parse(i.body.split("```json\n")[1]!.split("\n```")[0]!);
      assert.equal(contract.principal.approver, 'Connor (typed "now")');
      assert.equal(contract.input.repo, i.repo);
    }
    const rows = db.prepare("SELECT id, status, sibling_of FROM items ORDER BY created_at").all() as { id: string; status: string; sibling_of: string | null }[];
    assert.deepEqual(rows.map((r) => r.status), ["promoted", "promoted"]);
    assert.equal(rows[1]!.sibling_of, rows[0]!.id);
  });

  test("“approve” with two specs waiting asks which; “approve both” files both", async () => {
    const { brain, issues } = makeBrain();
    await brain.threadInstruction("root1", { kind: "build", all: true, now: false, text: "specs for both" }, "Connor", "m");
    const ask = await brain.threadInstruction("root1", { kind: "approve", all: false, now: false, text: "approve" }, "Connor", "m");
    assert.match(ask, /2 specs waiting .*Say \*\*approve both\*\*/);
    assert.equal(issues.length, 0);
    const ok = await brain.threadInstruction("root1", { kind: "approve", all: true, now: false, text: "approve both" }, "Connor", "m");
    assert.equal((ok.match(/📌/g) ?? []).length, 2);
  });

  test("a repo that isn't on the allowlist is refused, nothing is built", async () => {
    const { brain, issues } = makeBrain();
    const r = await brain.threadInstruction("root1", { kind: "build", all: false, now: true, text: "build this in ll-cockpit now" }, "Connor", "m");
    assert.match(r, /`ll-cockpit` isn't a build repo/);
    assert.equal(issues.length, 0);
  });

  test("paused Harbor builds nothing", async () => {
    const { brain, issues } = makeBrain();
    await (brain as unknown as { ctx: { storage: { put: (k: string, v: unknown) => Promise<void> } } }).ctx.storage.put("paused", { by: "Connor", at: "now" });
    assert.match(await brain.threadInstruction("root1", { kind: "build", all: true, now: true, text: "both now" }, "Connor", "m"), /paused/);
    assert.equal(issues.length, 0);
  });

  test("repo names in plain words", () => {
    const { brain } = makeBrain();
    assert.deepEqual(brain.reposIn("build it in harbor edge"), [EDGE]);
    assert.deepEqual(brain.reposIn("Nexus-Prime-AI-OS and harbor-edge"), [NEXUS, EDGE]);
    assert.deepEqual(brain.reposIn("nexus please"), [NEXUS]);
    assert.deepEqual(brain.reposIn("the harbor workspace"), [EDGE]);
    assert.deepEqual(brain.reposIn("build it"), []);
  });
});

describe("garden writes (no empty commits)", () => {
  test("writing a note with the same content makes no commit; a change does", async () => {
    const { brain } = makeBrain();
    const puts: string[] = [];
    const stored = "---\nstatus: spec\n---\nnote";
    Object.assign(brain, {
      gh: async (method: string, path: string) => {
        if (method === "PUT") return void puts.push(path);
        return { content: Buffer.from(stored).toString("base64"), sha: "s1" };
      },
    });
    const put = (brain as unknown as { putFile: (r: string, p: string, u: (prev: string | null) => string, m: string) => Promise<void> }).putFile.bind(brain);
    await put("o/harbor-edge", "knowledge/sources/x.md", (prev) => prev!, "Garden: x → spec");
    assert.deepEqual(puts, []);
    await put("o/harbor-edge", "knowledge/sources/x.md", (prev) => prev!.replace("spec", "approved"), "Garden: x → approved");
    assert.deepEqual(puts, ["/repos/o/harbor-edge/contents/knowledge/sources/x.md"]);
  });
});

describe("talk to build (638F, part 2)", () => {
  const addCard = (db: InstanceType<typeof DatabaseSync>, id: string, title: string) => {
    const spec = { title, kind: "feature", lane: "engine", priority: "P1", session: "S8", node_ids: [], effort: "S", description: "x", reuse: "build", source: "https://example.com/" + id,
      acceptance: ["`npm test` passes the new test file for this card", "`npm run check` exits 0 after the change"], evidence: ["npm test output"] };
    db.prepare("INSERT INTO items (id, source, url, title, author, created_at, status, priority, card, spec, space_id, root_id, message_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, "web", spec.source, title, "x", Date.now() + 1, "posted", "P1", "{}", JSON.stringify(spec), "team", "root1", "card-" + id);
  };

  test("the card's buttons offer “Build in both”, and tapping it drafts a spec in each repo", async () => {
    const { brain, issues, said } = makeBrain();
    const posts: { poll?: { answers: { text: string }[] } }[] = [];
    Object.assign(brain, { harbor: async (_m: string, _p: string, body: { poll?: { answers: { text: string }[] } }) => (posts.push(body), { message: { id: "poll1" }, member: { id: "agent" } }) });
    const b = brain as unknown as { postCardPoll: (s: string, r: string, id: string, t: string) => Promise<void>; actOnVote: (p: unknown, a: number, l: string[]) => Promise<void>; ctx: { storage: { get: (k: string) => Promise<unknown> } } };
    await b.postCardPoll("team", "root1", "url:https://github.com/storytold/craft-anything", "Craft Anything");
    assert.deepEqual(posts[0]!.poll!.answers.map((a) => a.text), ["Build in Nexus-Prime-AI-OS", "Build in harbor-edge", "Build in both", "Skip"]);
    const poll = await b.ctx.storage.get("poll:poll1");
    Object.assign(brain, { harbor: async () => ({ message: { id: "m" }, member: { id: "agent" } }) });
    await b.actOnVote(poll, 3, []);
    const summary = said.at(-1)!;
    assert.match(summary, /📝 Nexus-Prime-AI-OS: spec drafted/);
    assert.match(summary, /📝 harbor-edge: spec drafted/);
    assert.equal(issues.length, 0, "a vote drafts specs; filing still needs approval");
  });

  test("with several cards, a word from the title picks the card; otherwise it asks", async () => {
    const { brain, db } = makeBrain();
    addCard(db, "url:https://github.com/goodnight000/api-anything", "Integrate api-anything as a NEXUS Prime adapter");
    const vague = await brain.threadInstruction("root1", { kind: "build", all: true, now: false, text: "build it in both" }, "Connor", "m");
    assert.match(vague, /This thread has 2 cards: \*\*1\.\*\* Craft Anything · \*\*2\.\*\* Integrate api-anything/);
    const picked = await brain.threadInstruction("root1", { kind: "build", all: true, now: false, text: "build the api-anything one in both" }, "Connor", "m");
    assert.match(picked, /📝 Nexus-Prime-AI-OS: spec drafted/);
    const rows = db.prepare("SELECT id, status, sibling_of FROM items WHERE id LIKE '%api-anything%' ORDER BY created_at").all() as { status: string; sibling_of: string | null }[];
    assert.deepEqual(rows.map((r) => r.status), ["spec", "spec"]);
    const craft = db.prepare("SELECT status FROM items WHERE id = 'url:https://github.com/storytold/craft-anything'").get() as { status: string };
    assert.equal(craft.status, "posted", "the other card is untouched");
  });

  test("the model's reading is checked: it can only build or revise listed cards in listed repos", () => {
    const cards = [{ n: 1, id: "c1" }, { n: 2, id: "c2" }];
    const repos = [NEXUS, EDGE];
    assert.deepEqual(checkReading({ action: "build", card: 2, repos: "all" }, cards, repos), { kind: "build", cardId: "c2", repos: [], all: true });
    assert.deepEqual(checkReading({ action: "build", card: 1, repos: ["harbor-edge"] }, cards, repos), { kind: "build", cardId: "c1", repos: [EDGE], all: false });
    assert.equal(checkReading({ action: "approve", card: 1 }, cards, repos), null, "never approves");
    assert.equal(checkReading({ action: "deploy", card: 1 }, cards, repos), null);
    assert.equal(checkReading({ action: "build", card: 7, repos: "all" }, cards, repos), null, "unknown card");
    assert.equal(checkReading({ action: "build", card: 1, repos: ["ll-cockpit"] }, cards, repos), null, "unknown repo");
    assert.equal(checkReading({ action: "revise", card: 1, feedback: "" }, cards, repos), null);
    assert.deepEqual(checkReading({ action: "build" }, [{ n: 1, id: "only" }], repos), { kind: "build", cardId: "only", repos: [], all: false });
    assert.equal(checkReading("not json", cards, repos), null);
    assert.match(describeReading({ kind: "build", cardId: "c2", repos: [], all: true }, [{ id: "c2", title: "api-anything" }], repos), /draft a spec for \*\*api-anything\*\* in both repos\. Nothing is filed until you approve\./);
  });
});

describe("Harbor actions ping the phone (638H)", () => {
  test("specs waiting are loud; filed issues wait for the evening round-up (109); titles from shared cards are shown", async () => {
    const { brain } = makeBrain();
    (brain as unknown as { env: Record<string, string> }).env.NTFY_TOPIC = "t";
    const pings: { title: string; priority: string }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (r: Request) => (pings.push({ title: r.headers.get("title") ?? "", priority: r.headers.get("priority") ?? "" }), new Response("ok"))) as typeof fetch;
    try {
      await brain.threadInstruction("root1", { kind: "build", all: true, now: false, text: "both" }, "Connor", "m");
      assert.deepEqual(pings.map((p) => [p.title, p.priority]), [["Spec waiting for you: Nexus-Prime-AI-OS", "4"], ["Spec waiting for you: harbor-edge", "4"]]);
      await brain.threadInstruction("root1", { kind: "approve", all: true, now: false, text: "approve both" }, "Connor", "m");
      assert.equal(pings.length, 2, "he has just approved them: no need to ring him about it");
      const kept = await (brain as unknown as { ctx: { storage: { get(k: string): Promise<{ title: string }[]> } } }).ctx.storage.get("roundup");
      assert.deepEqual(kept.map((p) => p.title), ["Issue #101 filed in Nexus-Prime-AI-OS", "Issue #102 filed in harbor-edge"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
