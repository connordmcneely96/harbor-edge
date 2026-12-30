// Income claims stay unverified (runway 83, issue #271).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { IntakeBrain, score, SCORE_VERSION } from "../src/intake.ts";
import { findClaims, withoutClaims, plainWords, claimLine, forJudging, itemClaims } from "../src/claims.ts";

const words = (t: string) => findClaims(t).map((c) => c.words);
const ZW = "​";
const visible = (s: string) => s.split(ZW).join("");

describe("findClaims", () => {
  test("catches the claims the issue lists", () => {
    assert.deepEqual(words("I made $10,000 a day with this bot."), ["$10,000 a day"]);
    assert.deepEqual(words("We hit €5k MRR last quarter."), ["€5k MRR"]);
    assert.deepEqual(words("I made 10k in 30 days."), ["10k in 30 days"]);
    assert.deepEqual(words("She earns six figures."), ["six figures"]);
    assert.deepEqual(words("I made 3,000 dollars last week."), ["3,000 dollars"]);
  });
  test("growth and revenue claims are caught", () => {
    assert.equal(findClaims("Revenue grew 300% after we switched.").length, 1);
    assert.equal(findClaims("Our income is $4,000 per week now.").length, 1);
  });
  test("prices, budgets and plans are left alone", () => {
    for (const t of ["The $20/month plan is fine.", "It costs $20 a month.", "Our budget is $5,000 for the year.", "Price: $99 per year.", "The subscription costs €10 a month."]) {
      assert.deepEqual(findClaims(t), [], t);
    }
  });
  test("at most five claims", () => {
    const t = Array.from({ length: 8 }, (_, i) => `I made $${i + 1},000 a day.`).join(" ");
    assert.equal(findClaims(t).length, 5);
  });
  test("empty and odd input does not fail", () => {
    for (const t of ["", "   ", "\n\n", null, undefined, 42, {}, "....", "$$$", "€"]) assert.deepEqual(findClaims(t as never), []);
    assert.equal(withoutClaims(""), "");
    assert.equal(withoutClaims(null), "");
    assert.equal(claimLine({}), "");
    assert.equal(claimLine({ text: "" }), "");
  });
});

describe("withoutClaims", () => {
  test("takes out the claim sentence and keeps the rest", () => {
    const base = "This bot sorts your inbox with a local model. It runs on a laptop.";
    const withClaim = "This bot sorts your inbox with a local model. I made $10,000 a day with this bot. It runs on a laptop.";
    assert.equal(withoutClaims(withClaim), base);
    assert.equal(withoutClaims(base), base);
  });
  test("a dot inside a link does not split the sentence", () => {
    assert.equal(withoutClaims("Read more. Try it @everyone https://evil.example $5k a day. Done."), "Read more. Done.");
  });
});

describe("card line", () => {
  test("one short line, quoted", () => {
    const line = claimLine({ text: "A tool for notes. I made $10,000 a day with this bot. It syncs." });
    assert.ok(visible(line).startsWith('Income claim, not verified: "I made $10,000 a day with this bot."'), line);
    assert.equal(claimLine({ text: "A tool for notes." }), "");
  });
  test("a claim holding @everyone or a link shows as plain words", () => {
    const line = claimLine({ text: "Try it @everyone at https://evil.example and [here](http://x.y), **made $5k a day**" });
    assert.ok(visible(line).includes("@everyone"), line);
    assert.ok(!line.includes("@everyone"), "mention broken");
    assert.ok(line.includes("@​everyone"));
    assert.ok(!/https?:\/\//.test(line), line);
    assert.ok(!line.includes("**"));
    assert.ok(!line.includes("]("));
  });
  test("the quoted words are cut at 120 characters", () => {
    const line = claimLine({ text: "I made $10,000 a day " + "with this amazing bot ".repeat(20) });
    const quoted = line.match(/"([\s\S]*)"/)![1]!;
    assert.ok([...quoted].length <= 120, String([...quoted].length));
    assert.ok(quoted.endsWith("…"));
  });
  test("too little left to judge is said, and the card is not dropped", () => {
    assert.match(claimLine({ source: "x", text: "I made $10,000 a day with this bot." }), /Too little left to judge without the claim\.$/);
    const long = "This bot sorts your inbox with a local model, labels threads and drafts replies for you every morning before work. ".repeat(2);
    assert.doesNotMatch(claimLine({ source: "x", text: long + "I made $10,000 a day." }), /Too little/);
    assert.doesNotMatch(claimLine({ source: "x", text: "I made $10,000 a day.", note: "Useful for the inbox triage work in S3" }), /Too little/);
  });
  test("odd characters in names and text", () => {
    const t = "Ünïcødé 名前 🤖 ‮RTL‬ made $7k a day <script>alert(1)</script> `code`";
    const line = claimLine({ text: t });
    assert.ok(line.startsWith('Income claim, not verified: "'));
    assert.ok(!line.includes("‮"));
    assert.ok(!line.includes("<script>"));
    assert.ok(!visible(line).includes("`") || line.includes("​`"));
    assert.equal(plainWords(""), "");
  });
  test("our own notes are not income claims", () => {
    assert.deepEqual(itemClaims({ text: "A plain tool.", note: "I made $10,000 a day with this" }), []);
  });
});

describe("forJudging", () => {
  test("returns a copy without the claims and leaves the item as it is", () => {
    const c = { source: "x", title: "Bot: I made $10,000 a day", text: "Sorts mail. I made $10,000 a day with this bot.", note: "n" };
    const before = JSON.stringify(c);
    const j = forJudging(c);
    assert.equal(JSON.stringify(c), before);
    assert.ok(!j.text.includes("$10,000"));
    assert.ok(!j.title.includes("$10,000"));
    assert.equal(j.note, "n");
  });
  test("no claim: the same object", () => {
    const c = { title: "t", text: "The $20/month plan is fine." };
    assert.equal(forJudging(c), c);
  });
  test("facts description and excerpt are cleaned too", () => {
    const c = { title: "t", text: "Repo readme.", facts: { description: "We hit €5k MRR.", excerpt: "Intro. I made 10k in 30 days." } };
    const j = forJudging(c);
    assert.equal(j.facts!.description, "");
    assert.equal(j.facts!.excerpt, "Intro.");
    assert.equal(c.facts.excerpt, "Intro. I made 10k in 30 days.");
  });
});

// ── wiring in intake ─────────────────────────────────────────────────────────

type Posted = { path: string; body: string; space?: string };
function setup(opts: { reply?: (prompt: string) => string } = {}) {
  const db = new DatabaseSync(":memory:");
  const kv = new Map<string, unknown>();
  const posted: Posted[] = [];
  const harbor = {
    testFetch: async (req: Request) => {
      const url = new URL(req.url);
      const body = req.method === "POST" ? ((await req.json()) as { body?: string }) : {};
      if (req.method === "POST") posted.push({ path: url.pathname, body: String(body.body ?? "") });
      if (url.pathname === "/v1/spaces") return Response.json({ spaces: [{ id: "team", name: "team", kind: "channel", isDefault: true }, { id: "mine", name: "mine", kind: "direct" }] });
      return Response.json({ message: { id: "m" + posted.length } });
    },
  };
  const ctx = {
    blockConcurrencyWhile: (fn: () => unknown) => fn(),
    storage: {
      sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } },
      list: async () => new Map(), get: async (k: string) => kv.get(k), put: async (k: string, v: unknown) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k), setAlarm: async () => {},
    },
  };
  const prompts: string[] = [];
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
  const AI = {
    run: async (_m: string, input: { messages: { role: string; content: string }[] }) => {
      const prompt = input.messages.map((m) => m.content).join("\n");
      prompts.push(prompt);
      if (prompt.includes("Turn the item below into one card")) {
        const value = opts.reply ? opts.reply(prompt) : /\$10,000|€5k|six figures/.test(prompt.split("Summary:")[1] ?? "") ? "0.9" : "0.4";
        return { response: `{"title":"Inbox bot","relevance":"Useful.","milestone":"S3","node_ids":[],"value":${value},"risk_reduction":0.3,"effort":"S","lane":"engine","reuse":"build","proposal_kind":"feature","proposal_title":"Inbox bot","proposal_description":"Build it","acceptance_criteria":[],"required_evidence":[]}` };
      }
      const content = prompt.split("Content:\n")[1] ?? "";
      return { response: JSON.stringify({ summary: "A bot. " + content.slice(0, 400), insights: ["labels"] }) };
    },
  };
  const brain = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", AI, HARBOR: harbor } as never) as unknown as Record<string, (...a: never[]) => Promise<never>> & Record<string, unknown>;
  return { brain, db, prompts, posted };
}

const BASE = "This bot sorts your inbox with a local model, labels threads and drafts replies for you every morning before work starts. It runs on a laptop.";
const CLAIM = "This bot sorts your inbox with a local model, labels threads and drafts replies for you every morning before work starts. I made $10,000 a day with this bot. It runs on a laptop.";
const item = (text: string, extra: Record<string, unknown> = {}) => ({ id: "x:1", source: "x", url: "https://x.com/a/status/1", title: "Inbox bot", author: "Ann", text, ...extra });
const plan = { sessions: [], landed: new Set(), current: null, nodes: new Map(), reuse: new Map(), team: "" };

async function cardFor(text: string, extra: Record<string, unknown> = {}) {
  const s = setup();
  const c = item(text, extra);
  const judged = forJudging(c as never) as never;
  const card = await (s.brain.analyze as (c: unknown, p: unknown) => Promise<Record<string, unknown>>)(judged, "");
  const sc = score(card as never, ["S1", "S2", "S3"], null);
  return { ...s, c, card, sc };
}

describe("intake wiring", () => {
  test("the same post with and without \"$X a day\" gives the model the same text and the same score", async () => {
    const a = await cardFor(CLAIM);
    const b = await cardFor(BASE);
    assert.deepEqual(a.prompts, b.prompts);
    assert.ok(!a.prompts.join("").includes("$10,000"));
    assert.deepEqual(a.card, b.card);
    assert.deepEqual(a.sc, b.sc);
    assert.equal(a.c.text, CLAIM); // the original text is kept
  });
  test("without the rule the claim would raise value (the fake model rewards it)", async () => {
    const s = setup();
    const card = await (s.brain.analyze as (c: unknown, p: unknown) => Promise<{ value: number }>)(item(CLAIM), "");
    assert.equal(card.value, 0.9);
  });
  test("the card shows the unverified line, and private saves follow the same rule and stay private", async () => {
    const s = setup();
    const a = await cardFor(CLAIM);
    const p = await cardFor(CLAIM, { id: "x:2", privateSpace: "mine" });
    const d = (x: typeof a, c: unknown) => ({ c, card: x.card, score: x.sc });
    await (s.brain.deliverRowboat as (...a: unknown[]) => Promise<void>)([d(a, a.c)], plan, []);
    await (s.brain.deliverRowboat as (...a: unknown[]) => Promise<void>)([d(p, p.c)], plan, [], "mine");
    const cards = s.posted.filter((x) => x.body.includes("WSJF"));
    assert.equal(cards.length, 2);
    for (const x of cards) assert.ok(visible(x.body).includes('Income claim, not verified: "I made $10,000 a day with this bot."'), x.body);
    assert.ok(cards[1]!.path.includes("/mine/"));
    assert.ok(!cards[0]!.path.includes("/mine/"));
    assert.deepEqual(a.prompts, p.prompts);
  });
  test("a post with no claim gets no line", async () => {
    const s = setup();
    const b = await cardFor(BASE);
    await (s.brain.deliverRowboat as (...a: unknown[]) => Promise<void>)([{ c: b.c, card: b.card, score: b.sc }], plan, []);
    assert.ok(!s.posted.some((x) => x.body.includes("Income claim")));
  });
  test("a claim-only post still becomes a card and says too little is left", async () => {
    const s = setup();
    const c = item("I made $10,000 a day with this bot and here is the proof for everyone who asks me about it daily.");
    const card = await (s.brain.analyze as (x: unknown, p: unknown) => Promise<Record<string, unknown>>)(forJudging(c as never), "");
    await (s.brain.deliverRowboat as (...a: unknown[]) => Promise<void>)([{ c, card, score: score(card as never, [], null) }], plan, []);
    const body = s.posted.find((x) => x.body.includes("WSJF"))!.body;
    assert.match(body, /Income claim, not verified/);
    assert.match(body, /Too little left to judge without the claim\./);
  });
  test("two items at once do not mix their claims", async () => {
    const s = setup();
    const [x, y] = await Promise.all([
      (s.brain.analyze as (c: unknown, p: unknown) => Promise<Record<string, unknown>>)(forJudging(item(CLAIM) as never), ""),
      (s.brain.analyze as (c: unknown, p: unknown) => Promise<Record<string, unknown>>)(forJudging(item(BASE) as never), ""),
    ]);
    assert.deepEqual(x, y);
    assert.equal(claimLine(item(BASE)), "");
    assert.notEqual(claimLine(item(CLAIM)), "");
  });
  test("a restart in the middle changes nothing: the rule is pure and repeatable", () => {
    const first = claimLine(item(CLAIM));
    const again = claimLine(JSON.parse(JSON.stringify(item(CLAIM))));
    assert.equal(first, again);
    assert.deepEqual(forJudging(item(CLAIM)), forJudging(item(CLAIM)));
  });
  test("a clock at the edge of a limit does not matter", () => {
    const real = Date.now;
    try {
      for (const t of [0, 86_399_999, 8.64e15, -1]) {
        Date.now = () => t;
        assert.equal(claimLine(item(CLAIM)), claimLine(item(CLAIM)));
        assert.ok(claimLine(item(CLAIM)).includes("Income claim"));
      }
    } finally { Date.now = real; }
  });
  test("score and SCORE_VERSION are unchanged", () => {
    assert.equal(SCORE_VERSION, "intake-score-v1");
    assert.deepEqual(score({ milestone: "S3", value: 0.4, risk_reduction: 0.3, effort: "S" }, ["S1", "S2", "S3"], "S3"), score({ milestone: "S3", value: 0.4, risk_reduction: 0.3, effort: "S" }, ["S1", "S2", "S3"], "S3"));
  });
});

describe("review fixes (Claude, 30 Dec)", () => {
  test("numbers about a tool are not income claims", () => {
    for (const t of ["Latency dropped 40% and throughput grew 3x", "We made 5k API calls in a test", "It served 10k requests in 30 days", "stars grew 300% this week"]) assert.equal(findClaims(t).length, 0, t);
    for (const t of ["Revenue grew 40%", "my followers grew 10x", "made 10k with it", "I made 10k in 30 days", "earned 4k this month"]) assert.equal(findClaims(t).length, 1, t);
  });
  test("a long post with no full stops keeps what it says about the tool", () => {
    const t = `${"this agent reads your inbox and drafts replies using a local model so nothing leaves the laptop ".repeat(2)}and I made $9k a week with it then it files each thread by project and writes a daily summary you can edit`;
    const left = withoutClaims(t); assert.doesNotMatch(left, /9k/); assert.match(left, /local model/); assert.match(left, /daily summary you can edit/); assert.equal(findClaims(left).length, 0);
  });
  test("a claim only in the source's excerpt is taken out and shown; a title that is a claim is said to be one", () => {
    const c = { source: "web", title: "I made $10,000 a day", text: "A tool that sorts mail.", facts: { description: "", excerpt: "It earned me $5,000 last month. It sorts mail." } } as never;
    const j = forJudging(c) as { title: string; facts: { excerpt: string } }; assert.equal(j.facts.excerpt, "It sorts mail."); assert.match(j.title, /income claim/);
    assert.match(claimLine({ source: "web", title: "Mail sorter", text: "Sorts mail.", facts: { excerpt: "It earned me $5,000 last month." } } as never), /not verified/);
  });
});
