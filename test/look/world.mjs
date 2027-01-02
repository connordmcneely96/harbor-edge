// A made-up Harbor for looking at the app (runway 72). Every name, number and link here is invented: no real message, plan or key.
import { bridgeView, cardItems, merge as mergeQueue, pullItems } from "../../src/review-queue.ts";
import { mergesByWeek, progressOf } from "../../src/sprint-list.ts";
import { layOut } from "../../src/review.ts";
import { buildCatalog } from "../../src/catalog.ts";
import { factsFrom, screen as loadoutScreen } from "../../src/loadout.ts";
import { sortedBuilders, countWords } from "../../src/builders.ts";

const now = Date.now(), H = 3_600_000, repo = "acme/tide-table";
const card = (id, title, x = {}) => ({ id, title, lane: "engine", repo, priority: "P1", ...x });
const poll = (id, answers) => ({ id, author: { memberId: "bot" }, body: "x", poll: { question: "q", expiresAt: new Date(now + 30 * 24 * H).toISOString(), votes: [], answers: answers.map((text, i) => ({ id: i + 1, text })) } });
const states = ["done", "built", "part", "review", "building", "todo", "todo", "hold"];
const list = {
  asOf: "2026-12-29", seenAt: "2026-12-29T16:30:00Z", groups: [["harbor", "Harbor MVP"], ["nexus", "Nexus MVP"], ["after", "After the MVP"]],
  sprints: Array.from({ length: 48 }, (_, i) => ({ id: String(i + 1), title: ["Show the tide", "A very long sprint title that has to wrap on a small phone without cutting a word", "Quiet hours"][i % 3], group: ["harbor", "nexus", "after"][i % 3], section: ["A · First", "B · Second"][i % 2], status: "todo", who: ["Claude", "Grok", "Antigravity"][i % 3], what: "Made up for the check.", proof: "It shows.", todo: ["One thing", "Another thing"] })),
};
const byId = Object.fromEntries(list.sprints.map((s, i) => [s.id, states[i % states.length]]));
const merged = Array.from({ length: 40 }, (_, i) => ({ number: i + 1, title: "x", merged_at: new Date(now - i * 50 * H).toISOString() }));
const at = new Date(now).toISOString(), progress = { rule: "live", night: { on: true, from: 1350, to: 390 }, at, github: true, ...progressOf(list, byId, mergesByWeek(merged, now)), asksPerMerge: 0.4, quality: { days: 28, settled: 40, merged: 36, unused: 4, undone: 1, hours: 3.5, tasks: 20, reworked: 3 }, qualityBefore: { days: 28, settled: 30, merged: 24, unused: 6, undone: 2, hours: 9, tasks: 14, reworked: 5 } };
const pull = { repo, pr: 12, state: "open", url: `https://github.com/${repo}/pull/12`, at: now - 2 * H };
const run = (number, title, state, done, x = {}) => ({ repo, number, title, state, steps: ["Read the rules", "Write it", "Tests", "Open the pull request"].map((text, i) => ({ done: i < done, text })), run: "7", startedAt: now - H, updatedAt: now - H / 6, took: null, pull: null, open: true, link: `https://github.com/${repo}/issues/${number}`, ...x });

/** What each address answers. A path the app asks for and this doesn't know is a finding, not a silent blank. */
// Runway 181: the one list of what waits, made by the real code from made-up rows.
const waiting = bridgeView(mergeQueue([
  { name: "cards", status: "ok", items: cardItems([{ id: "H-3AAAAA", kind: "spec", title: "Morning summary from real records", link: "/acme/s/sp1/t/r3", since: null }, { id: "H-1AAAAA", kind: "card", title: "One briefing call for every agent, so nobody starts cold", link: "/acme/s/sp1/t/r1", since: now - 72 * H }, { id: "H-9AAAAA", kind: "card", title: "Hidden" }], (r) => r.id === "H-9AAAAA") },
  { name: "pull requests", status: "ok", items: pullItems([{ repo, pr: 12, url: `https://github.com/${repo}/pull/12`, state: "open", checks: "success", updated_at: now - 3 * H }]) },
], now, null));
export const world = {
  "/api/v1/bridge": { at: now, you: "Sam", youId: "u1", later: {}, back: [], repos: [{ id: repo, name: "tide-table", open: true }], github: {}, sprints: {}, paused: null, deploy: { at: now - 9 * H, line: "🟢 Live: every merged change is deployed." }, lanes: { engine: 1, ui: 0, limit: 2 }, spend: { usd: 0.42, cap: 20, perAgent: { "Tide Agent": { usd: 0.42, cap: 10, calls: 212 } } }, review: { open: 1, mergedToday: 4 }, queue: { cards: 2, specs: 1, queued: 0 }, alerts: { channels: ["ntfy"] },
    decide: [{ ...card("H-3AAAAA", "Morning summary from real records"), kind: "spec", link: "/acme/s/sp1/t/r3", polls: ["p3"], message: null, since: null }, { ...card("H-1AAAAA", "One briefing call for every agent, so nobody starts cold"), kind: "card", read: "page", link: "/acme/s/sp1/t/r1", polls: ["p1"], message: "c1", source: "https://example.com/a", since: now - 72 * H }],
    building: [card("H-4AAAAA", "Vendor the design pack", { blocked: { reason: "It needs one answer" }, issue: `https://github.com/${repo}/issues/4` })], pulls: [pull],
    builds: { onDeck: [], building: [card("H-4AAAAA", "Vendor the design pack", { blocked: { reason: "blocked", question: "Should the pack keep its own fonts, or use the ones Harbor already has?" }, issue: `https://github.com/${repo}/issues/4` })], review: [card("H-5AAAAA", "Stuck flags and an attempt log", { pull: { pr: 12, url: pull.url, state: "open", checks: "success" }, stage: { kind: "watching", label: "Watching 2/3" } })], shipped: [card("H-6AAAAA", "Quiet hours", { pull: { pr: 9, url: pull.url, state: "merged", at: now - 30 * H }, stage: { kind: "done", label: "Done", mergedBy: "sam" } })], failed: 0, blocked: 1, shippedWeek: 1 },
    waiting,
    apps: [{ name: "Free chat", url: "https://chat.example.com", what: "Ask a free model" }] },
  "/api/v1/sprints/progress": progress,
  "/api/v1/sprints": { ...list, rule: "live", live: true, broken: {}, states: byId, builds: {}, pulls: {}, approved: {}, confirmed: {}, at, progress },
  "/api/v1/agents": { at, paused: null, blind: [], runs: [run(8, "One briefing call for every agent", "working", 2), run(7, "Stuck flags", "done", 4, { took: "4m 52s", pull: 12 })], held: [], usage: [{ agent: "claude", runs: 7, merged: 5, nothing: 2, before: 4 }, { agent: "unknown", runs: 1, merged: 0, nothing: 0, before: 0 }], crew: [{ id: "claude", names: ["Claude"], state: "working", line: "Building one thing now", reach: "Starts when you mention it", engine: "claude", work: [] }, { id: "grok", names: ["Grok"], state: "quiet", line: "Nothing open", reach: "Woken when you mention it", engine: "grok", work: [] }], tries: [{ repo, issue: 7, agent: "claude", at: now - H, outcome: "worked", why: "", title: "Stuck flags" }] },
  // Runway 320: the builders, made by the real code. One order a free builder may take, one any browser builder may take, a long odd title, one held.
  "/api/v1/agents/builders": { repo, paused: false, builders: sortedBuilders().map((b) => ({ ...b, count: countWords(b, { mimo: { built: 3, merged: 2 }, deepseek: { built: 0, merged: 0 } }) })), given: [31],
    orders: [{ number: 30, title: "A very long order title with an unbreakable_word_that_goes_on_and_on_and_on and 🌊 emoji (runway 9)", free: true, holder: null, browser: true }, { number: 31, title: "Held by a browser builder", free: false, holder: "Mistral Vibe Code", browser: false }, { number: 32, title: "Changes an old file", free: false, holder: null, browser: true }] },
  "/api/v1/catchup": { text: "I don't know when you were last here. Last 24 hours: Pull request #41 merged in tide-table; 2 green checks.\n\nWaiting for you (1 of 1):\n1. Pull request #42 waits for a merge\n   Evidence: checks: green; 12 tests added\n   Risk: low; new files only\n   Choice: it merges; a deploy is still needed\n   Undo: revert it" },
  "/api/v1/loadout": { ...loadoutScreen(factsFrom({ routes: [{ task: "lld.answer", model: "@cf/example/made-up-model-32b" }], skills: [{ id: "clock-in", name: "clock-in" }], tools: [{ id: "mcp:demo", name: "demo", on: true, notSetUp: false }, { id: "mcp:later", name: "later", on: false, notSetUp: true }], seats: { grok: now - H }, now, routerVersion: "router-v3" })), toolsRead: true, leftOut: 0 },
  "/api/v1/catalog": await buildCatalog({ servers: "" }),
  "/api/v1/pull": { repo, pr: 12, title: "Stuck flags and an attempt log (runway 268)", body: "**Changed**\n- Quiet tasks raise a flag\n\n**Passed**\n- 959 tests", by: "sam", url: pull.url, state: "open", conflicts: false, add: 3, del: 1, files: 1, more: 0, needs: { ask: true, line: "Needs a person: a new or changed package (package.json); sending email (src/a-very-long-mail-gate-name.ts); 2 files not read" }, secret: false, checks: { word: "passed", runs: [{ name: "check", state: "success", url: "" }] }, chapters: layOut([{ filename: "src/tide.ts", status: "modified", additions: 3, deletions: 1, changes: 4, patch: "@@ -1,2 +1,4 @@\n-const a = 1;\n+const a = 2;\n+const b = 'a rather long line of code that is wider than a small phone screen';\n+export { a, b };\n x" }]) },
  "/api/v1/push": { key: null },
  "/v1/me": { member: { id: "u1", displayName: "Sam" } },
  "/v1/members": { members: [{ id: "u1", displayName: "Sam" }, { id: "bot", displayName: "Tide Agent", ownerId: "u1" }, { id: "a1", displayName: "Claude", ownerId: "u1" }, { id: "h1", displayName: "LLD Agent", ownerId: "u1" }] },
  "/v1/unread": { spaces: [{ spaceId: "sp1", head: 91, readOffset: 74, unreadRoots: 3, unreadMentions: 1, threads: [] }] },
  "/v1/activity": { seenAt: null, names: { bot: "Tide Agent", u1: "Sam" }, items: ["mention", "reply", "reaction"].map((kind, i) => ({ id: String(i), kind, spaceId: "sp1", spaceKind: "shared", spaceName: "team", message: { id: "r1", author: { memberId: "bot" }, postedAt: at, body: "The morning summary is ready to read, and it is long enough to wrap" }, actors: [{ memberId: "bot" }], at, unread: i < 2, ...(kind === "reaction" ? { emoji: "🎉" } : {}) })) },
  "/v1/spaces": { spaces: [{ id: "sp1", name: "team", kind: "public", unread: 2 }, { id: "sp2", name: "inbox", kind: "public" }] },
};
const threads = {
  r1: [{ id: "c1", author: { memberId: "bot" }, postedAt: at, body: "**One briefing call**\n\nOne read-only call returns the rules and the open tasks.\n\n- Fewer wasted tokens\n- The same answer at every door\n\nSource: https://example.com/a" }, poll("p1", ["Build in tide-table", "Skip"])],
  r3: [{ id: "s3", author: { memberId: "bot" }, postedAt: at, body: "# Spec: morning summary\n\nWhy: one message instead of five.\n\n1. Post at 07:00\n2. Name only real records" }, poll("p3", ["Approve spec → build in tide-table", "Revise (re-draft)", "Drop it"])],
};
export function answer(path) {
  const t = path.match(/\/threads\/(\w+)$/)?.[1];
  if (t) return { root: { id: t, author: { memberId: "bot" }, postedAt: at, body: "Daily intake" }, messages: threads[t] ?? [], replies: threads[t] ?? [] };
  if (/\/stream$/.test(path)) return { messages: [{ id: "r1", offset: 1, author: { memberId: "bot" }, postedAt: at, body: "Daily intake", replyCount: 2 }] };
  return world[path];
}
