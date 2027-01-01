// Provider payment rules (src/provider-rules.ts, runway 250 / #217).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  DATE_READ,
  NOT_FOUND_SOURCE,
  PAYMENT_WAYS,
  PROVIDERS,
  PROVIDER_RULES,
  RULE_ANSWERS,
  checkPayment,
  getProviderRule,
  providerOfEngine,
} from "../src/provider-rules.ts";
import { AGENT_RECORDS } from "../src/agent-records.ts";

describe("provider rules table", () => {
  test("covers every provider and payment way exactly once with metadata", () => {
    assert.equal(PROVIDER_RULES.length, PROVIDERS.length * PAYMENT_WAYS.length);
    for (const provider of PROVIDERS) {
      for (const way of PAYMENT_WAYS) {
        const matches = PROVIDER_RULES.filter((r) => r.provider === provider && r.way === way);
        assert.equal(matches.length, 1, `${provider}/${way}`);
        const row = matches[0]!;
        assert.ok((RULE_ANSWERS as readonly string[]).includes(row.answer), `${provider}/${way} answer`);
        assert.ok(row.reason.trim().length > 0 && !row.reason.includes("\n"), `${provider}/${way} one-line reason`);
        assert.ok(row.source.trim().length > 0, `${provider}/${way} source`);
        assert.equal(row.dateRead, DATE_READ, `${provider}/${way} dateRead`);
      }
    }
  });

  test("table is frozen and rows whose source was not found answer ask", () => {
    assert.ok(Object.isFrozen(PROVIDER_RULES));
    for (const row of PROVIDER_RULES) {
      assert.ok(Object.isFrozen(row));
      if (row.source === NOT_FOUND_SOURCE) {
        assert.equal(row.answer, "ask", `${row.provider}/${row.way}`);
      }
    }
  });

  test("matches the documented answers for every provider", () => {
    for (const provider of PROVIDERS) {
      assert.equal(getProviderRule(provider, "own-key")?.answer, "yes", `${provider}/own-key`);
      assert.equal(getProviderRule(provider, "plan-in-harbor")?.answer, "no", `${provider}/plan-in-harbor`);
      assert.equal(getProviderRule(provider, "free-pool")?.answer, "ask", `${provider}/free-pool`);
    }
    assert.equal(getProviderRule("claude", "own-runtime")?.answer, "yes");
    assert.match(getProviderRule("claude", "own-runtime")!.reason, /unmodified Claude Code/);
    assert.equal(getProviderRule("chatgpt", "own-runtime")?.answer, "yes");
    assert.match(getProviderRule("chatgpt", "own-runtime")!.reason, /only the person controls/);
    assert.equal(getProviderRule("google", "own-runtime")?.answer, "ask");
    assert.match(getProviderRule("google", "own-runtime")!.reason, /hosted use/);
    assert.equal(getProviderRule("grok", "own-runtime")?.answer, "ask");
    assert.match(getProviderRule("grok", "own-runtime")!.reason, /xAI's own rule was not found/);
    assert.equal(getProviderRule("grok", "own-runtime")?.source, NOT_FOUND_SOURCE);
  });

  test("sources match the official pages read on 24 Dec 2026 without claiming legal advice", () => {
    assert.equal(getProviderRule("claude", "own-runtime")?.source, "Claude Code legal and compliance");
    assert.equal(getProviderRule("chatgpt", "own-runtime")?.source, "OpenAI Sign in with ChatGPT terms, copy of 19 Dec");
    assert.equal(getProviderRule("google", "plan-in-harbor")?.source, "Google AI developer forum staff replies");
    for (const row of PROVIDER_RULES) {
      assert.doesNotMatch(row.reason, /legal advice/i);
      assert.doesNotMatch(row.source, /legal advice/i);
    }
  });
});

describe("checkPayment", () => {
  test("picking plan-in-harbor for a hosted Google agent is refused with the staff reply reason", () => {
    const d = checkPayment({ provider: "Google", way: "plan-in-harbor" });
    assert.equal(d.allowed, false);
    assert.equal(d.answer, "no");
    assert.match(d.reason, /Google staff say to use an API key when another product runs Antigravity/);
    assert.equal(d.row?.provider, "google");
    assert.equal(d.row?.dateRead, "2026-12-24");
  });

  test("plan-in-harbor is refused for every provider", () => {
    for (const provider of PROVIDERS) {
      const d = checkPayment({ provider, way: "plan-in-harbor" });
      assert.equal(d.allowed, false, provider);
      assert.equal(d.answer, "no", provider);
      assert.ok(d.reason.length > 0, provider);
    }
  });

  test("allows only explicit yes rows", () => {
    for (const provider of PROVIDERS) {
      const ownKey = checkPayment({ provider, way: "own-key" });
      assert.equal(ownKey.allowed, true, `${provider}/own-key`);
      assert.equal(ownKey.answer, "yes", `${provider}/own-key`);
    }
    assert.equal(checkPayment({ provider: "Claude", way: "own-runtime" }).allowed, true);
    assert.equal(checkPayment({ provider: " ChatGPT ", way: " own-runtime " }).allowed, true);
    const googleRuntime = checkPayment({ provider: "google", way: "own-runtime" });
    assert.equal(googleRuntime.allowed, false);
    assert.equal(googleRuntime.answer, "ask");
    const grokRuntime = checkPayment({ provider: "grok", way: "own-runtime" });
    assert.equal(grokRuntime.allowed, false);
    assert.equal(grokRuntime.answer, "ask");
  });

  test("free-pool refuses private content and asks for public or omitted content", () => {
    for (const provider of PROVIDERS) {
      const priv = checkPayment({ provider, way: "free-pool", content: "private" });
      assert.equal(priv.allowed, false, `${provider} private`);
      assert.equal(priv.answer, "no", `${provider} private`);
      assert.match(priv.reason, /public work only/i);

      const pub = checkPayment({ provider, way: "free-pool", content: "public" });
      assert.equal(pub.allowed, false, `${provider} public`);
      assert.equal(pub.answer, "ask", `${provider} public`);
      assert.match(pub.reason, /free model/i);

      const omitted = checkPayment({ provider, way: "free-pool" });
      assert.equal(omitted.allowed, false, `${provider} omitted`);
      assert.equal(omitted.answer, "ask", `${provider} omitted`);
    }
  });

  test("a free model named later still needs the work to be known public", () => {
    const later = PROVIDER_RULES.map((r) => (r.way === "free-pool" ? { ...r, answer: "yes" as const, source: "named by a person" } : r));
    assert.equal(checkPayment({ provider: "google", way: "free-pool", content: "public" }, later).allowed, true);
    assert.equal(checkPayment({ provider: "google", way: "free-pool" }, later).answer, "ask");
    assert.equal(checkPayment({ provider: "google", way: "free-pool", content: "private" }, later).answer, "no");
  });

  test("something that is not a name is not repeated back", () => {
    const key = "sk-abcdefghijklmnop1234567890";
    assert.equal(checkPayment({ provider: key, way: "own-key" }).reason.includes(key), false);
    assert.equal(checkPayment({ provider: "grok", way: key }).reason.includes(key), false);
  });

  test("every agent on record has a row", () => {
    for (const r of AGENT_RECORDS) assert.ok(getProviderRule(providerOfEngine(r.engine), r.pays), r.id);
    assert.equal(providerOfEngine("xena"), null);
  });

  test("refuses unknown providers, unknown ways, unknown content scopes, and prototype names", () => {
    for (const provider of ["unknown", "openai", "anthropic", "gemini", "", "   ", "constructor", "__proto__", "toString", null, undefined, 42]) {
      const d = checkPayment({ provider, way: "own-key" });
      assert.equal(d.allowed, false, String(provider));
      assert.equal(d.answer, "no", String(provider));
      assert.equal(d.row, null, String(provider));
      assert.match(d.reason, /Unknown provider/);
      assert.equal(getProviderRule(provider, "own-key"), null);
    }

    for (const way of ["my-plan", "subscription", "", "constructor", "__proto__", "valueOf", null, undefined]) {
      const d = checkPayment({ provider: "claude", way });
      assert.equal(d.allowed, false, String(way));
      assert.equal(d.answer, "no", String(way));
      assert.equal(d.row, null, String(way));
      assert.match(d.reason, /Unknown payment way/);
      assert.equal(getProviderRule("claude", way), null);
    }

    for (const content of ["team", "secret", "", null, 123]) {
      const d = checkPayment({ provider: "claude", way: "free-pool", content });
      assert.equal(d.allowed, false, String(content));
      assert.equal(d.answer, "no", String(content));
      assert.equal(d.row, null, String(content));
      assert.match(d.reason, /Unknown content scope/);
    }

    const badInput = checkPayment(null as never);
    assert.equal(badInput.allowed, false);
    assert.equal(badInput.answer, "no");
    assert.equal(badInput.row, null);
  });
});

// ── runway 250, part 2: enforcement ──
import { STALE_DAYS, gatePayment, paymentChangeRefusal, payIntent, ruleAge, type ProviderRule } from "../src/provider-rules.ts";
import { RUNNING_TODAY, payGateOf, recordForEngine, runsToday } from "../src/agent-records.ts";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const DAY = 86_400_000;

describe("gatePayment", () => {
  test("a refused way is one line: what was asked, why, the page, the date", () => {
    const g = gatePayment({ engine: "gemini", way: "plan-in-harbor", now: NOW });
    assert.equal(g.verdict, "stop");
    assert.match(g.line, /^Asked: google paid by plan-in-harbor\. Not allowed: .+ Source: Google AI developer forum staff replies, read 2026-12-24\.$/);
    assert.ok(!g.line.includes("\n"));
  });
  test("an allowed way goes; a yes never comes from a not-found source", () => {
    assert.equal(gatePayment({ engine: "claude", way: "own-runtime", now: NOW }).verdict, "go");
    assert.equal(gatePayment({ engine: "grok", way: "own-key", now: NOW }).verdict, "go");
    assert.equal(gatePayment({ engine: "grok", way: "own-runtime", now: NOW }).verdict, "ask");
  });
  test("unknown maker, unknown way, nothing recorded: ask, never yes", () => {
    for (const [engine, way] of [["zork", "own-key"], ["claude", "barter"], ["claude", null], ["claude", ""], [undefined, undefined], ["cla\u0000ude\n<b>", "own-key"]] as const) {
      const g = gatePayment({ engine, way, now: NOW });
      assert.equal(g.verdict, "ask", `${engine}/${way}`);
      assert.equal(g.unknown, true);
      assert.ok(!g.line.includes("\n") && !g.line.includes("<b>") && !g.line.includes("\u0000"));
    }
    assert.match(gatePayment({ engine: "claude", way: null, now: NOW }).line, /not on record/);
  });
  test("a long pasted string is never repeated", () => {
    const g = gatePayment({ engine: "claude", way: "sk-abcdefghijklmnopqrstuvwxyz0123456789", now: NOW });
    assert.equal(g.verdict, "ask");
    assert.ok(!g.line.includes("sk-abcdef"));
  });
  test("stale at 90 days: the edge, and only words change", () => {
    const read = Date.parse(DATE_READ);
    assert.equal(ruleAge(DATE_READ, read + STALE_DAYS * DAY), false);
    assert.equal(ruleAge(DATE_READ, read + STALE_DAYS * DAY + 1), true);
    assert.equal(ruleAge(DATE_READ, NaN), null);
    assert.equal(ruleAge("not a date", NOW), null);
    const fresh = gatePayment({ engine: "claude", way: "plan-in-harbor", now: read + STALE_DAYS * DAY });
    const old = gatePayment({ engine: "claude", way: "plan-in-harbor", now: read + STALE_DAYS * DAY + DAY });
    assert.doesNotMatch(fresh.line, /read a while ago/);
    assert.match(old.line, /read 2026-12-24 \(read a while ago\)\./);
    assert.equal(fresh.verdict, old.verdict);
    assert.match(gatePayment({ engine: "claude", way: "plan-in-harbor", now: NaN }).line, /age not checked/);
  });
  test("an agent that runs today keeps running; the line says what a person decides", () => {
    const g = gatePayment({ engine: "grok", way: "own-runtime", now: NOW, running: true });
    assert.equal(g.verdict, "go");
    assert.equal(g.grandfathered, true);
    assert.match(g.line, /A person decides/);
    const no = gatePayment({ engine: "claude", way: "plan-in-harbor", now: NOW, running: true });
    assert.equal(no.verdict, "go");
    assert.equal(no.grandfathered, true);
  });
  test("running today does not excuse private content in the free pool", () => {
    const g = gatePayment({ engine: "grok", way: "free-pool", content: "private", now: NOW, running: true });
    assert.equal(g.verdict, "stop");
  });
  test("a made-up table is used, and a yes row without a source still asks", () => {
    const rows: ProviderRule[] = [{ provider: "claude", way: "own-key", answer: "yes", reason: "ok", source: NOT_FOUND_SOURCE, dateRead: DATE_READ }];
    assert.equal(gatePayment({ engine: "claude", way: "own-key", now: NOW }, rows).verdict, "ask");
  });
});

describe("Harbor's agents today", () => {
  test("every running agent still runs; each rule that touches one is named", () => {
    const touched: string[] = [];
    for (const { id, pays } of RUNNING_TODAY) {
      const r = AGENT_RECORDS.find((x) => x.id === id)!;
      assert.equal(r.pays, pays);
      assert.equal(runsToday(r), true);
      const g = payGateOf(r, NOW);
      assert.equal(g.verdict, "go", id);
      if (g.grandfathered) touched.push(id);
    }
    assert.deepEqual(touched, ["grok-chief", "gemini-agent", "antigravity"]);
  });
  test("change how one pays and it is no longer excused", () => {
    const r = { ...AGENT_RECORDS.find((x) => x.id === "antigravity")!, pays: "free-pool" as const };
    assert.equal(runsToday(r), false);
    assert.equal(payGateOf(r, NOW).verdict, "ask");
  });
  test("wake engines find their record", () => {
    assert.equal(recordForEngine("grok")?.id, "grok-chief");
    assert.equal(recordForEngine("gemini")?.id, "gemini-agent");
    assert.equal(recordForEngine("antigravity")?.id, "antigravity");
    assert.equal(recordForEngine("zork"), undefined);
  });
});

describe("no silent move to a paid key; the pay command", () => {
  test("only a person moves an agent onto an API key", () => {
    assert.match(paymentChangeRefusal("own-runtime", "own-key", "system")!, /Only a person/);
    assert.match(paymentChangeRefusal("own-runtime", "own-key", "agent")!, /Only a person/);
    assert.equal(paymentChangeRefusal("own-runtime", "own-key", "person"), null);
    assert.equal(paymentChangeRefusal("own-key", "own-key", "system"), null);
    assert.equal(paymentChangeRefusal(null, "own-key", "system") !== null, true);
  });
  test("payIntent", () => {
    assert.deepEqual(payIntent("pay grok"), { agent: "grok" });
    assert.deepEqual(payIntent("Pay Chief of Staff?"), { agent: "Chief of Staff" });
    assert.equal(payIntent("pay"), null);
    assert.equal(payIntent("payment plans"), null);
    assert.equal(payIntent(""), null);
  });
});

test("talk that begins with pay is not a question about an agent", () => {
  for (const t of ["pay attention to this", "pay attention", "pay the invoice for the new hosting", "payment", "please pay"]) assert.equal(payIntent(t), null, t);
  assert.deepEqual(payIntent("pay Chief of Staff?"), { agent: "Chief of Staff" });
});
