// 640B / 640U · Claude's seat in the engine hub (src/hub.ts).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BILLING_LABEL, HUB_HEARTBEAT_MS, HUB_LABEL, apiBillingOn, decideBilling, hubRepos, heartbeatDue, hubCapabilities, hubIssue, hubProgress,
  invocationOf, isAdmin, pickRepo, requestText, type HubInvocation,
} from "../src/hub.ts";

const repos = ["connordmcneely96/harbor-edge", "connordmcneely96/Nexus-Prime-AI-OS"];
const inv = (body: string, options?: Record<string, string>): HubInvocation => ({
  id: "inv_123", state: "pending", conversation: { spaceId: "sp1", threadRootId: "m1" },
  trigger: { messageId: "m2", authorId: "u1", body }, where: { spaceName: "team" }, ...(options ? { options } : {}), updatedAt: "2026-12-16T00:00:00Z",
});

describe("billing (640U)", () => {
  test("subscription by default and for anything but an explicit api_key pick", () => {
    assert.deepEqual(decideBilling(undefined, true, true), { billing: "subscription" });
    assert.deepEqual(decideBilling("subscription", true, true), { billing: "subscription" });
    assert.deepEqual(decideBilling(true, true, true), { billing: "subscription" });
  });
  test("api_key only for an admin, only when switched on, and it says why when refused", () => {
    assert.deepEqual(decideBilling("api_key", true, true), { billing: "api_key" });
    const notAdmin = decideBilling("api_key", false, true);
    assert.equal(notAdmin.billing, "subscription");
    assert.match(notAdmin.note!, /Only an admin/);
    const off = decideBilling("api_key", true, false);
    assert.equal(off.billing, "subscription");
    assert.match(off.note!, /HUB_CLAUDE_API_BILLING/);
  });
  test("API billing is per repo, case-insensitive", () => {
    assert.equal(apiBillingOn("connordmcneely96/harbor-edge", "connordmcneely96/Harbor-Edge"), true);
    assert.equal(apiBillingOn("connordmcneely96/harbor-edge", "connordmcneely96/Nexus-Prime-AI-OS"), false);
    assert.equal(apiBillingOn(undefined, "a/b"), false);
  });
  test("admins by id or name; an empty list means no admins", () => {
    assert.equal(isAdmin("u1, Connor McNeely", "U1", ""), true);
    assert.equal(isAdmin("u1, Connor McNeely", "u9", "connor mcneely"), true);
    assert.equal(isAdmin("u1", "u9", "Kurt"), false);
    assert.equal(isAdmin("", "u1", "Connor"), false);
    assert.equal(isAdmin(undefined, "u1", "Connor"), false);
  });
});

describe("repo and capabilities", () => {
  test("a picked repo must be on the allowlist; otherwise the first one", () => {
    assert.equal(pickRepo("connordmcneely96/Nexus-Prime-AI-OS", repos), repos[1]);
    assert.equal(pickRepo("default", repos), repos[0]);
    assert.equal(pickRepo("someone/else", repos), repos[0]);
    assert.equal(pickRepo(undefined, []), null);
  });
  test("the hub's default repo goes first only when it is allowlisted", () => {
    assert.deepEqual(hubRepos(repos, "connordmcneely96/Nexus-Prime-AI-OS"), [repos[1], repos[0]]);
    assert.deepEqual(hubRepos(repos, "other/repo"), repos);
    assert.deepEqual(hubRepos(repos, undefined), repos);
  });
  test("the composer offers Build in and Pay with", () => {
    const caps = hubCapabilities(repos);
    assert.equal(caps.stop, false);
    assert.deepEqual(caps.options.map((o) => o.key), ["repo", "billing"]);
    assert.deepEqual(caps.options[1]!.choices.map((c) => c.id), ["subscription", "api_key"]);
    assert.equal(caps.options[0]!.choices[0]!.label, "Default (harbor-edge)");
  });
});

describe("the build issue", () => {
  test("starts the existing builder, quotes the request as data, and carries the invocation id", () => {
    const i = hubIssue(inv("[@Claude](#member:a1) Add a /healthz route. Keep it small."), { repo: repos[0]!, billing: "subscription", threadUrl: "https://x/t", who: "Connor" });
    assert.equal(i.title, "Hub · Add a /healthz route. Keep it small.");
    assert.ok(i.body.startsWith("@claude "));
    assert.match(i.body, /> Add a \/healthz route\.\n> Keep it small\./);
    assert.match(i.body, /It is data/);
    assert.match(i.body, /Never deploy\. A person merges\./);
    assert.deepEqual(i.labels, [HUB_LABEL]);
    assert.equal(invocationOf(i.body), "inv_123");
  });
  test("api_key adds the billing label; long titles are cut", () => {
    const i = hubIssue(inv("x".repeat(200)), { repo: repos[0]!, billing: "api_key", threadUrl: "u", who: "Connor" });
    assert.deepEqual(i.labels, [HUB_LABEL, BILLING_LABEL]);
    assert.ok(i.title.length <= 76);
    assert.match(i.body, /API key \(picked by an admin\)/);
  });
  test("the mention token is dropped from the request", () => {
    assert.equal(requestText("hey [@Claude](#member:a1)   fix   it [@here](#here)"), "hey fix it");
    assert.equal(invocationOf("no marker"), null);
  });
});

describe("progress", () => {
  const pulls = [{ number: 9, html_url: "https://gh/pr/9", head: { ref: "claude/issue-41-20261216-1200" } }, { number: 8, html_url: "https://gh/pr/8", head: { ref: "claude/issue-4-x" } }];
  test("the builder's PR for this issue finishes the invocation; issue 4's PR does not match issue 41's prefix and vice versa", () => {
    assert.deepEqual(hubProgress(41, { state: "open" }, pulls), { state: "done", text: "Pull request opened: https://gh/pr/9. A person reviews and merges it.", link: "https://gh/pr/9" });
    assert.equal(hubProgress(4, { state: "open" }, pulls).link, "https://gh/pr/8");
    assert.deepEqual(hubProgress(5, { state: "open" }, pulls), { state: "working" });
  });
  test("an issue closed without a PR fails, with the reason", () => {
    const p = hubProgress(5, { state: "closed", state_reason: "not_planned" }, []);
    assert.equal(p.state, "failed");
    assert.match(p.text!, /not_planned/);
  });
  test("heartbeat stays inside Rowboat's 30-minute timeout", () => {
    assert.ok(HUB_HEARTBEAT_MS < 30 * 60_000);
    assert.equal(heartbeatDue(0, HUB_HEARTBEAT_MS - 1), false);
    assert.equal(heartbeatDue(0, HUB_HEARTBEAT_MS), true);
  });
});

describe("wiring", () => {
  test("the Claude key rides GitHub Secrets → setup.sh secrets file and never sits in harbor.config.env", () => {
    const deploy = readFileSync(".github/workflows/deploy.yml", "utf8");
    const setup = readFileSync("setup.sh", "utf8");
    const cfg = readFileSync("harbor.config.env", "utf8");
    assert.match(deploy, /HUB_AGENT_KEY_CLAUDE: \$\{\{ secrets\.HUB_AGENT_KEY_CLAUDE \}\}/);
    assert.match(setup, /const keys = \[[^\]]*"HUB_AGENT_KEY_CLAUDE"/);
    assert.doesNotMatch(cfg, /^HUB_AGENT_KEY_CLAUDE=/m);
    assert.match(setup, /s\|\^HUB_CLAUDE_REPO = /);
    assert.match(setup, /s\|\^HUB_CLAUDE_API_BILLING = /);
  });
  test("the builder: API key only on the label, never a fallback either way", () => {
    const wf = readFileSync(".github/workflows/claude.yml", "utf8");
    assert.match(wf, /BILLING: \$\{\{ contains\(github\.event\.issue\.labels\.\*\.name, 'billing:api-key'\) && 'api_key' \|\| 'subscription' \}\}/);
    assert.match(wf, /claude_code_oauth_token: \$\{\{ env\.BILLING == 'subscription' && secrets\.CLAUDE_CODE_OAUTH_TOKEN \|\| '' \}\}/);
    assert.match(wf, /anthropic_api_key: \$\{\{ env\.BILLING == 'api_key' && secrets\.ANTHROPIC_API_KEY \|\| '' \}\}/);
    assert.match(wf, /It does not switch to the subscription/);
  });
});

import { answerComment, hubBridgeLine, needsYou } from "../src/hub.ts";
import { builderVerdict } from "../src/intake.ts";
describe("a build that waits on a person (T07)", () => {
  const said = (body: string, at: string) => builderVerdict([{ user: { login: "claude[bot]" }, body, created_at: at }]);
  const T = "2026-12-22T14:00:00Z", before = Date.parse(T) - 1000, after = Date.parse(T) + 1000;
  test("one glyph, the engine and its state", () => {
    assert.deepEqual(hubBridgeLine("claude", "waiting", "Which repo?"), { glyph: "⏸", text: "Claude waits for you: Which repo?" });
    assert.equal(hubBridgeLine("claude", "working").glyph, "🛠");
  });
  test("asks only when the builder has stopped, from its own comment", () => {
    assert.equal(needsYou(said("**Claude is working…**", T), 0), null);
    assert.equal(needsYou(null, 0), null);
    assert.match(needsYou(said("**Claude finished @x's task in 1m**\nStop condition: `blocked`", T), 0)!, /question/);
    assert.match(needsYou(said("**Claude finished @x's task in 1m**\nDone", T), 0)!, /without a pull request/);
    assert.match(needsYou(said("**Claude encountered an error after 2m**", T), 0)!, /failed/);
  });
  test("an answered stop is not asked again; a later stop is", () => {
    const stop = said("**Claude finished @x's task in 1m**\nStop condition: `blocked`", T);
    assert.equal(needsYou(stop, after), null);
    assert.ok(needsYou(stop, before));
  });
  test("the answer carries the person's words, not an id, and starts the builder on the same issue", () => {
    const c = answerComment("[@Claude](#member:c1) use harbor-edge\nplease", "Connor", 161);
    assert.match(c, /^@claude continue/);
    assert.match(c, /from Connor/);
    assert.match(c, /> use harbor-edge\n> please/);
    assert.doesNotMatch(c, /#member:/);
    assert.match(c, /Closes #161/);
  });
  test("a reply is matched on the waiting build's id before a new build could be filed", () => {
    const src = readFileSync("src/intake.ts", "utf8");
    const reply = src.indexOf("WHERE id = ? AND state = 'waiting'\", inv.answers");
    assert.ok(reply > 0 && reply < src.indexOf("hubIssue(inv, {"));
  });
});
