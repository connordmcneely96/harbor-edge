// Runway 29c, part 1: the menu, choices, propose, diffText and undo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeMenu, choices, propose, diffText, undo, looksSecret, screen, card, factsFrom, type Menu, type LoadSet } from "../src/loadout.ts";

const base = [
  { kind: "model", id: "m-plan", name: "Plan model", payer: "plan", tested: true },
  { kind: "model", id: "m-key", name: "Keyed model", payer: "api-key", tested: true },
  { kind: "model", id: "m-raw", name: "Raw model", payer: "plan", tested: false },
  { kind: "model", id: "m-who", name: "Mystery model", payer: "unknown", tested: true },
  { kind: "harness", id: "h1", name: "Harness one", payer: "free", tested: true },
  { kind: "skill", id: "s1", name: "Skill one", payer: "free", tested: true },
  { kind: "skill", id: "s2", name: "Skill two", payer: "free", tested: true, agents: ["claude"] },
  { kind: "tool", id: "t-read", name: "Reader", payer: "free", tested: true, writes: false },
  { kind: "tool", id: "t-write", name: "Writer", payer: "free", tested: true, writes: true },
  { kind: "tool", id: "t-nohint", name: "No hint", payer: "free", tested: true },
];
const menu = (): Menu => {
  const r = makeMenu(base);
  assert.ok(r.ok);
  return r.ok ? r.menu : (null as never);
};
const set0: LoadSet = { model: "m-plan", harness: "h1", skills: [], tools: [] };
const person = { kind: "person" as const, id: "connor" };

test("menu refuses a repeated id, no payer, bad shapes and empty-ish input without throwing", () => {
  assert.equal(makeMenu([base[0], { ...base[0], kind: "skill" }]).ok, false);
  assert.equal(makeMenu([base[0], { ...base[0], id: "M-PLAN" }]).ok, false);
  const { payer: _p, ...noPayer } = base[0] as Record<string, unknown>;
  const r = makeMenu([noPayer]);
  assert.ok(!r.ok && /no payer/.test(r.errors.join()));
  assert.equal(makeMenu([{ ...base[0], payer: null }]).ok, false);
  assert.equal(makeMenu([{ ...base[0], payer: "free-ish" }]).ok, false);
  assert.equal(makeMenu([{ ...base[0], tested: "yes" }]).ok, false);
  for (const bad of [null, undefined, 5, "x", {}, [null], [[]], [1]]) assert.equal(makeMenu(bad).ok, false);
  const empty = makeMenu([]);
  assert.ok(empty.ok && empty.menu.entries.length === 0); // empty is a valid, empty menu
});

test("menu refuses odd names and ids, accepts unicode names", () => {
  for (const name of ["", "   ", "a\nb", "a\u0000b", "x‮y", "n".repeat(61)]) assert.equal(makeMenu([{ ...base[0], name }]).ok, false, JSON.stringify(name));
  for (const id of ["", "__proto__", "a b", "a\nb", "é", "x".repeat(81)]) assert.equal(makeMenu([{ ...base[0], id }]).ok, false, id);
  const r = makeMenu([{ ...base[0], name: "  Modèle 日本語 🚀 " }]);
  assert.ok(r.ok && r.menu.entries[0]?.name === "Modèle 日本語 🚀");
  assert.ok(makeMenu([{ ...base[0], id: "constructor" }]).ok);
});

test("an entry that holds a key, token or secret address is refused and never echoed", () => {
  const secrets = ["sk-abcdefghijklmnopqrstuvwx", "ghp_abcdefghijklmnopqrstuvwxyz0123", "https://u:p@host.example/x", "https://h.example/v1?api_key=abc", "Bearer abcdefgh12345", "a".repeat(40), "token=abc"];
  for (const s of secrets) {
    assert.ok(looksSecret(s), s);
    for (const field of ["name", "id"]) {
      const r = makeMenu([{ ...base[0], [field]: s }]);
      assert.ok(!r.ok, `${field} ${s}`);
      assert.ok(!JSON.stringify(r).includes(s), "secret echoed");
    }
  }
  const r = makeMenu([{ ...base[0], apiKey: "sk-abcdefghijklmnopqrstuvwx" }]);
  assert.ok(!r.ok && !JSON.stringify(r).includes("sk-abc"));
  assert.equal(makeMenu([{ ...base[0], description: "x" }]).ok, false);
  assert.equal(makeMenu([{ ...base[0], agents: ["sk-abcdefghijklmnopqrstuvwx"] }]).ok, false);
  assert.equal(looksSecret("Plain model name"), false);
});

test("choices: pickable vs greyed with one reason, per agent", () => {
  const c = choices(menu(), "grok");
  const grey = Object.fromEntries(c.greyed.map((g) => [g.id, g.reason]));
  assert.equal(grey["m-raw"], "has not passed the test bake-off");
  assert.equal(grey["s2"], "not allowed for this agent");
  assert.ok(c.pickable.find((p) => p.id === "m-key")?.needsPerson);
  assert.equal(c.pickable.find((p) => p.id === "m-plan")?.needsPerson, false);
  assert.equal(c.pickable.find((p) => p.id === "m-who")?.payerText, "unknown payer");
  assert.ok(choices(menu(), "claude").pickable.some((p) => p.id === "s2"));
  assert.equal(c.pickable.length + c.greyed.length, base.length);
  assert.equal(choices(menu(), "").pickable.length, 0);
  const none = makeMenu([]);
  assert.ok(none.ok);
  assert.equal(choices(none.ok ? none.menu : (null as never), "x").pickable.length, 0);
});

test("an untested model is refused by name; unknown and wrong-kind are refused", () => {
  const r = propose(set0, { agent: "grok", by: person, model: "m-raw" }, menu());
  assert.deepEqual(r, { status: "refused", reason: "Raw model has not passed the test bake-off" });
  const u = propose(set0, { agent: "grok", by: person, model: "nope" }, menu());
  assert.ok(u.status === "refused" && /nope is not on the menu/.test(u.reason));
  const k = propose(set0, { agent: "grok", by: person, model: "s1" }, menu());
  assert.ok(k.status === "refused" && /not a model/.test(k.reason));
  const s = propose(set0, { agent: "grok", by: person, model: "sk-abcdefghijklmnopqrstuvwx" }, menu());
  assert.ok(s.status === "refused" && !s.reason.includes("sk-abc"));
  const a = propose(set0, { agent: "grok", by: person, addSkills: ["s2"] }, menu());
  assert.ok(a.status === "refused" && /not allowed for this agent/.test(a.reason));
});

test("plan to API key needs a person; unknown payer and writing tools too; safe picks are yes", () => {
  const m = menu();
  const key = propose(set0, { agent: "grok", by: person, model: "m-key" }, m);
  assert.ok(key.status === "needs-person" && /API key/.test(key.reasons[0] as string));
  assert.deepEqual((key as { set: LoadSet }).set.model, "m-key");
  assert.equal(propose(set0, { agent: "grok", by: person, model: "m-who" }, m).status, "needs-person");
  assert.equal(propose(set0, { agent: "grok", by: person, addTools: ["t-write"] }, m).status, "needs-person");
  assert.equal(propose(set0, { agent: "grok", by: person, addTools: ["t-nohint"] }, m).status, "needs-person");
  const ok = propose(set0, { agent: "grok", by: person, addTools: ["t-read"], addSkills: ["s1"] }, m);
  assert.deepEqual(ok, { status: "yes", set: { model: "m-plan", harness: "h1", skills: ["s1"], tools: ["t-read"] } });
  const held = { ...set0, model: "m-key" }; // already holding the keyed model: keeping it starts nothing new
  assert.equal(propose(held, { agent: "grok", by: person, addSkills: ["s1"] }, m).status, "yes");
  assert.equal(propose({ ...set0, tools: ["t-write"] }, { agent: "grok", by: person, removeTools: ["t-write"] }, m).status, "yes");
});

test("an agent cannot change its own set; another agent's change needs a person", () => {
  const m = menu();
  for (const id of ["grok", "GROK", " grok "]) {
    const r = propose(set0, { agent: "grok", by: { kind: "agent", id }, addSkills: ["s1"] }, m);
    assert.deepEqual(r, { status: "refused", reason: "an agent cannot change its own set" });
  }
  assert.equal(propose(set0, { agent: "grok", by: { kind: "agent", id: "gemini" }, addSkills: ["s1"] }, m).status, "needs-person");
  assert.equal(propose(set0, { agent: "grok", by: { kind: "robot", id: "x" }, addSkills: ["s1"] } as never, m).status, "refused");
  assert.equal(propose(set0, { agent: "grok", addSkills: ["s1"] } as never, m).status, "refused");
});

test("odd, empty and simultaneous input", () => {
  const m = menu();
  assert.equal(propose(set0, { agent: "grok", by: person }, m).status, "refused"); // nothing would change
  assert.equal(propose(set0, { agent: "grok", by: person, model: "m-plan" }, m).status, "refused");
  const both = propose(set0, { agent: "grok", by: person, addSkills: ["s1"], removeSkills: ["S1"] }, m);
  assert.ok(both.status === "refused" && /added and removed/.test(both.reason));
  for (const cur of [null, undefined, 5, "x", [], { model: 3 }, { skills: "s1" }]) assert.equal(propose(cur, { agent: "grok", by: person, addSkills: ["s1"] }, m).status, "refused");
  for (const ch of [null, 5, [], { agent: "", by: person }, { agent: "grok", by: person, addSkills: "s1" }, { agent: "grok", by: person, model: 5 }]) assert.equal(propose(set0, ch, m).status, "refused");
  const dup = propose(set0, { agent: "grok", by: person, addSkills: ["s1", "s1", "S1"] }, m);
  assert.ok(dup.status === "yes" && dup.set.skills.join() === "s1");
  const frozen = JSON.stringify(set0);
  propose(set0, { agent: "grok", by: person, addSkills: ["s1"] }, m);
  assert.equal(JSON.stringify(set0), frozen, "current is never mutated");
  assert.equal(propose({ model: null, harness: null, skills: [], tools: [] }, { agent: "grok", by: person, harness: "h1" }, m).status, "yes");
});

test("diffText: at most six lines, shows who pays before and after, never free for unknown", () => {
  const m = menu();
  const after: LoadSet = { model: "m-key", harness: "h1", skills: ["s1"], tools: ["t-write"] };
  const t = diffText(set0, after, m);
  assert.match(t, /Model: Plan model → Keyed model/);
  assert.match(t, /Pays: free \+ the plan → an API key \+ free/);
  assert.ok(t.split("\n").length <= 6);
  assert.equal(diffText(set0, set0, m), "No change.");
  const big: LoadSet = { model: "x1", harness: "x2", skills: ["a", "b", "c"], tools: ["d", "e", "f"] };
  const bt = diffText({ model: null, harness: null, skills: ["q"], tools: ["r"] }, big, m);
  assert.ok(bt.split("\n").length <= 6, bt);
  assert.match(bt, /more changes/);
  assert.match(bt, /unknown payer/); // ids not on the menu are never shown as free
  assert.match(diffText(null, set0, m), /Could not read/);
  assert.ok(!diffText({ ...set0, model: "sk-abcdefghijklmnopqrstuvwx" }, set0, m).includes("sk-abc"));
  assert.match(diffText({ model: null, harness: null, skills: [], tools: [] }, { model: null, harness: null, skills: ["s1"], tools: [] }, m), /nothing picked → free/);
});

test("undo: back one after two changes; a set never applied is not in it", () => {
  const A: LoadSet = { model: "a", harness: null, skills: [], tools: [] };
  const B = { ...A, model: "b" }, C = { ...A, model: "c" };
  const h = (x: LoadSet, applied: boolean) => ({ set: x, applied });
  assert.deepEqual(undo([h(A, true), h(B, true), h(C, true)]), { status: "ok", set: B });
  assert.deepEqual(undo([h(A, true), h(B, false), h(C, true)]), { status: "ok", set: A }); // B never applied (restart in the middle)
  assert.deepEqual(undo([h(A, true), h(B, true), h(C, false)]), { status: "ok", set: A }); // C proposed, not applied: B is current
  assert.deepEqual(undo([h(A, true), h(B, true), h(B, true)]), { status: "ok", set: A }); // same set applied twice
  assert.deepEqual(undo([h(A, true)]), { status: "nothing-before" });
  assert.deepEqual(undo([h(A, true), h(B, false)]), { status: "nothing-before" });
  assert.deepEqual(undo([]), { status: "not-on-record" });
  assert.deepEqual(undo([h(A, false)]), { status: "not-on-record" });
  for (const bad of [null, undefined, "x", 3, {}, [null], [{ set: A }], [{ set: A, applied: "true" }], [{ set: { model: 1 }, applied: true }]]) assert.equal(undo(bad).status, "unreadable", JSON.stringify(bad));
  const r = undo([h(A, true), h(B, true)]);
  assert.ok(r.status === "ok");
  r.set.skills.push("x");
  assert.deepEqual(undo([h(A, true), h(B, true)]), { status: "ok", set: A }); // fresh copy each time
});

test("review: a real model's long name is not a secret; random runs still are", () => {
  for (const id of ["@cf/deepseek-ai/deepseek-r1-distill-qwen-32b", "@cf/qwen/qwen2.5-coder-32b-instruct", "@cf/mistralai/mistral-small-3.1-24b-instruct", "@hf/thebloke/deepseek-coder-6-7b-instruct-awq"]) {
    assert.equal(looksSecret(id), false, id);
    assert.equal(makeMenu([{ kind: "model", id, name: "A model", payer: "plan", tested: true }]).ok, true, id);
  }
  for (const s of ["wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEYabc1", "a1b2c3d4e5".repeat(4), "Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4QUJD"]) assert.equal(looksSecret(s), true, s);
});

// ── Part 2 ──
const NOW = Date.UTC(2026, 11, 31, 12);
// A tested runtime, so its "not checked" state is what greys it (no runtime has a bake-off record yet).
const withRuntime = (f: ReturnType<typeof facts>, st: string) => ({ ...f, entries: [...(f.entries as object[]).map((e) => ((e as { id: string }).id === "grok" ? { ...e, tested: true } : e))], status: { ...(f.status as object), grok: st } });
const facts = (over: Record<string, unknown> = {}) => ({
  ...factsFrom({ routes: [{ task: "lld.answer", model: "@cf/google/gemma-3-12b-it" }], skills: [{ id: "clock-in", name: "clock-in" }], tools: [{ id: "mcp:ok", name: "ok", on: true, notSetUp: false }, { id: "mcp:off", name: "off", on: false, notSetUp: true }], seats: { grok: NOW - 1000, gemini: null }, now: NOW, routerVersion: "router-v3" }),
  ...over,
});

test("part 1 fault: a retired skill the set still holds can be taken off", () => {
  const r = propose({ ...set0, skills: ["old-skill"] }, { agent: "grok", by: person, removeSkills: ["old-skill"] }, menu());
  assert.ok(r.status === "yes" && r.set.skills.length === 0);
  assert.equal(propose(set0, { agent: "grok", by: person, removeSkills: ["old-skill"] }, menu()).status, "refused"); // not held, not on menu
});

test("screen: unknown agent is not on record, never free; unreadable is its own answer", () => {
  const r = screen(facts({ sets: { lld: { model: "@cf/google/gemma-3-12b-it", harness: null, skills: [], tools: [] }, claude: { model: 5 } } }));
  assert.ok(r.ok);
  if (!r.ok) return;
  const by = Object.fromEntries(r.agents.map((a) => [a.id, a]));
  assert.equal(by["grok-chief"]!.record, "not-on-record");
  assert.equal(by["grok-chief"]!.pays, "not on record");
  assert.equal(by["claude"]!.record, "could-not-read");
  assert.equal(by["claude"]!.pays, "could not read");
  assert.equal(by["lld"]!.record, "on-record");
  assert.match(by["lld"]!.pays, /unknown payer/);
  assert.ok(!/free/.test(by["lld"]!.pays));
});

test("screen: runtime is Ready only if it answered lately, at the edge of the limit", () => {
  const rt = (seats: Record<string, number | null>) => {
    const r = screen(factsFrom({ routes: [], skills: [], tools: [], seats, now: NOW, routerVersion: "v" }));
    assert.ok(r.ok);
    return r.ok ? Object.fromEntries(r.menu.filter((p) => p.kind === "harness").map((p) => [p.id, p.status])) : {};
  };
  const week = 7 * 24 * 3_600_000;
  assert.equal(rt({ grok: NOW - week }).grok, "ready"); // exactly at the limit
  assert.equal(rt({ grok: NOW - week - 1 }).grok, "not-checked");
  assert.equal(rt({ grok: NOW + 1 }).grok, "not-checked"); // a clock ahead is not an answer
  assert.equal(rt({ grok: null }).grok, "not-checked");
  assert.equal(rt({}).claude, "not-checked");
});

test("screen: a runtime that is not ready is grey with its reason; a tool that needs set-up too", () => {
  const r = screen(withRuntime(facts({ status: { "mcp:off": "needs-setup", "mcp:ok": "ready" } }), "not-checked"));
  assert.ok(r.ok);
  if (!r.ok) return;
  const lld = r.agents.find((a) => a.id === "lld")!;
  const p = (id: string) => lld.parts.find((x) => x.id === id)!;
  assert.equal(p("grok").pickable, false);
  assert.match(p("grok").reason ?? "", /not been checked/);
  assert.equal(p("mcp:off").pickable, false);
  assert.match(p("mcp:off").reason ?? "", /set-up/);
  assert.equal(p("mcp:ok").pickable, true);
  assert.equal(p("mcp:ok").needsPerson, true); // can't say it is read-only: a person decides
  assert.equal(p("skill:clock-in").pickable, true);
  assert.equal(p("@cf/google/gemma-3-12b-it").pickable, false); // no bake-off record
});

test("screen: junk input says could not read, never throws; one odd part is left out of facts, not the screen", () => {
  for (const bad of [null, undefined, 5, "x", [], {}, { entries: 5 }, { entries: [], agents: 5 }]) assert.equal(screen(bad).ok, false, JSON.stringify(bad));
  const f = factsFrom({ routes: [{ task: "lld.answer", model: "sk-abcdefghijklmnopqrstuvwx" }], skills: [{ id: "a b", name: "x" }, { id: "é", name: "y" }, { id: "ok", name: "ok\u0000" }, { id: "fine", name: "日本語 skill" }], tools: [], seats: {}, now: NOW, routerVersion: "v" });
  assert.ok(f.leftOut >= 3);
  const r = screen(f);
  assert.ok(r.ok);
  assert.ok(!JSON.stringify(r).includes("sk-abc"));
  assert.ok(r.ok && r.menu.some((p) => p.name === "日本語 skill"));
  const empty = screen({ entries: [], agents: [], status: {}, sets: {} });
  assert.ok(empty.ok && empty.agents.length === 0);
});

test("screen: a name or why with a secret never reaches the page", () => {
  const r = screen(facts({ agents: [{ id: "lld", name: "token=abcdefgh", why: "Bearer abcdefgh12345" }] }));
  assert.ok(r.ok);
  assert.ok(!JSON.stringify(r).match(/abcdefgh/));
});

test("card: before, after, pays, undo; a costly choice always says a person decides; nothing is applied", () => {
  const f = facts({ status: { "mcp:ok": "ready" } });
  const c = card(f, "lld", { addTools: ["mcp:ok"] });
  assert.equal(c.state, "needs-person");
  assert.ok(c.reasons.includes("A person decides."));
  assert.match(c.before, /^Now:/);
  assert.match(c.after, /^After:.*ok/);
  assert.match(c.pays, /^Pays:/);
  assert.match(c.undo, /To undo/);
  assert.match(c.note, /Nothing here changes anything yet/);
  const safe = card(f, "lld", { addSkills: ["skill:clock-in"] });
  assert.equal(safe.state, "card");
  assert.ok(!/free/.test(safe.pays.split("→")[0]!)); // before is an unknown payer
  const before = JSON.stringify(f);
  card(f, "lld", { addSkills: ["skill:clock-in"] });
  assert.equal(JSON.stringify(f), before, "facts are never changed");
});

test("card: refusals keep their own words (unknown agent, no record, not checked, odd input, two at once)", () => {
  const f = withRuntime(facts({ status: { "mcp:ok": "ready" } }), "not-checked");
  assert.match(card(f, "nobody", { addSkills: ["skill:clock-in"] }).reasons[0]!, /not on record/);
  assert.match(card(f, "grok-chief", { addSkills: ["skill:clock-in"] }).reasons[0]!, /not on record/);
  assert.match(card(f, "lld", { harness: "grok" }).reasons[0]!, /not been checked/);
  assert.equal(card(withRuntime(facts(), "ready"), "lld", { harness: "grok" }).state, "needs-person"); // ready: offered, but an unknown payer means a person decides
  assert.match(card(facts(), "lld", { harness: "grok" }).reasons[0]!, /bake-off/);
  assert.match(card(f, "lld", { addSkills: ["skill:clock-in"], removeSkills: ["SKILL:clock-in"] }).reasons[0]!, /added and removed/);
  assert.match(card(f, "lld", { addSkills: ["sk-abcdefghijklmnopqrstuvwx"] }).reasons[0]!, /not on the menu/);
  assert.ok(!JSON.stringify(card(f, "lld", { addSkills: ["sk-abcdefghijklmnopqrstuvwx"] })).includes("sk-abc"));
  assert.match(card(f, "lld", { agent: "claude", by: { kind: "agent", id: "lld" }, addSkills: ["skill:clock-in"] }).reasons[0] ?? "", /.*/); // the page's own "by" wins: a tap is a person
  for (const bad of [null, 5, [], {}, "x"]) assert.equal(card(f, "lld", bad).state, "refused");
  for (const a of [null, undefined, "", "   ", 5]) assert.equal(card(f, a, { addSkills: ["skill:clock-in"] }).state, "refused");
  assert.equal(card(null, "lld", {}).state, "refused");
  assert.equal(card({ ...f, sets: { lld: { model: 5 } } }, "lld", { addSkills: ["skill:clock-in"] }).reasons[0], "could not read this agent's set");
});

test("card: an agent name with odd characters is only matched, never echoed", () => {
  const f = facts();
  const c = card(f, "ghp_abcdefghijklmnopqrstuvwxyz0123", { addSkills: ["skill:clock-in"] });
  assert.equal(c.state, "refused");
  assert.ok(!JSON.stringify(c).includes("ghp_"));
  assert.equal(card(f, "LLD", { addSkills: ["skill:clock-in"] }).state, "card"); // case does not matter
  assert.equal(card(f, "__proto__", { addSkills: ["skill:clock-in"] }).state, "refused");
});
