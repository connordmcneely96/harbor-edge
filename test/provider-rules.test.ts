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
