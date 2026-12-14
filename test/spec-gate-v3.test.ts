// 639C: spec gate v3. The 9 Nov audit of 8 approved specs found 6 that asked for things that can't work
// (SKILL.md folders a repo doesn't have, Docker/Python apps inside the Worker, an npm package that only exists
// on pip, deploy.yml edits builders may not make, evidence that is only `git diff`). All 8 passed v2.
// These replay their real wording.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { gateSpec, writerPrompt, type Draft } from "../src/spec.ts";
import type { SourceFacts } from "../src/source-facts.ts";
import { repoNamedIn } from "../src/intake.ts";

const draft = (over: Partial<Draft>): Draft => ({
  title: "t", description: "", acceptance: ["`npm test` exits 0 with the new test passing", "GET /_intake/x returns 200 with JSON"],
  evidence: ["Output of `npm test` showing the new test passing"], contracts: "", out_of_scope: [], effort: "S",
  value: "Harbor's intake agent gets this capability when it reads links from the team's spaces.",
  touches_deploy_config: false, split_suggestion: "", ...over,
});
const facts = (over: Partial<SourceFacts>): SourceFacts => ({ kind: "repo", packages: [], install: [], skills: [], files: [], excerpt: "", ...over });
const hard = (g: ReturnType<typeof gateSpec>) => g.findings.filter((f) => f.level === "hard").map((f) => f.text).join(" | ");

describe("spec gate v3 (639C): the 8 Nov specs", () => {
  test("Mem0 / RAGFlow / rea-video: vendoring SKILL.md folders the source doesn't have fails", () => {
    const d = draft({ title: "Adopt Mem0 SKILL.md folders as agent memory layer", acceptance: ["File 'SKILL.md' exists in 'mem0ai/mem0' at pinned commit in repo", "Directory 'mem0ai/mem0' is vendored under 'skills/mem0' in repo"] });
    const g = gateSpec(d, "https://github.com/mem0ai/mem0", { facts: facts({ kind: "package", repo: "mem0ai/mem0", files: ["mem0", "pyproject.toml"], install: ["pip install mem0ai"] }) });
    assert.equal(g.verdict, "fail");
    assert.match(hard(g), /SKILL\.md folders, but the source has none/);
    assert.equal(g.version, "spec-gate-v4");
  });

  test("Open WebUI: a Docker app specced as a Worker route fails", () => {
    const d = draft({ title: "Integrate Open WebUI", acceptance: ["A new file `src/open-webui.ts` is added with a basic integration script.", "A new route `/open-webui` is added to `src/worker.ts` to serve Open WebUI."] });
    const g = gateSpec(d, "https://github.com/open-webui/open-webui", { facts: facts({ repo: "open-webui/open-webui", files: ["Dockerfile", "backend", "src", "package.json"], install: ["docker run -d -p 3000:8080 ghcr.io/open-webui/open-webui:main"] }) });
    assert.equal(g.verdict, "fail");
    assert.match(hard(g), /self-hosted server \(Docker\)/);
  });

  test("Khoj: npm install of a pip-only package fails, and the Python app in the Worker fails", () => {
    const d = draft({ title: "Integrate Khoj AI", acceptance: ["File 'khoj-integration.ts' is added to 'src/' with Khoj API initialization code.", "Command 'npm install khoj' is added to 'setup.sh' to install Khoj as a dependency."] });
    const g = gateSpec(d, "https://github.com/khoj-ai/khoj", { facts: facts({ kind: "package", repo: "khoj-ai/khoj", files: ["pyproject.toml", "src"], install: ["pip install khoj"] }) });
    assert.equal(g.verdict, "fail");
    assert.match(hard(g), /installs `khoj` from npm/);
    assert.match(hard(g), /self-hosted Python app/);
  });

  test("Orbit: a criterion that edits deploy.yml fails", () => {
    const d = draft({ acceptance: ["The `deploy.yml` workflow includes a new step to build and deploy Orbit's MCP server", "`npm test` passes with the new orbit test"] });
    const g = gateSpec(d, "https://github.com/coollabsio/orbit", { facts: facts({ kind: "mcp-server", repo: "coollabsio/orbit" }) });
    assert.match(hard(g), /builder may not make/);
  });

  test("evidence that is only git diff / cat fails; one behaviour check is enough", () => {
    const only = draft({ evidence: ["Output of `git diff setup.sh` showing the new file inclusion.", "Output of `cat README.md`"] });
    assert.match(hard(gateSpec(only, "https://example.com/x")), /evidence only shows files/);
    const mixed = draft({ evidence: ["Output of `git diff setup.sh`", "Output of `npm test` showing orbit-mcp.test passing"] });
    assert.doesNotMatch(hard(gateSpec(mixed, "https://example.com/x")), /evidence only shows files/);
  });

  test("a grounded spec for the same kind of source passes: connect to a running instance, with a test", () => {
    const d = draft({ title: "Connect Harbor to a running Open WebUI", description: "OPEN_WEBUI_URL setting; GET /open-webui redirects when it is set, 503 with setup steps when not.",
      acceptance: ["GET /open-webui returns 302 to OPEN_WEBUI_URL when it is set", "GET /open-webui returns 503 naming OPEN_WEBUI_URL when it is unset"],
      evidence: ["`npm test` output with open-webui.test passing"], out_of_scope: ["Running Open WebUI itself (needs Connor: container config)"] });
    const g = gateSpec(d, "https://github.com/open-webui/open-webui", { facts: facts({ repo: "open-webui/open-webui", files: ["Dockerfile", "package.json"], install: ["docker run ghcr.io/open-webui/open-webui:main"] }) });
    assert.notEqual(g.verdict, "fail", hard(g));
  });

  test("a real skill repo can still be vendored (v2 behaviour kept)", () => {
    const d = draft({ description: "Copy tdd into .claude/skills/ at a pinned commit with the MIT license.", acceptance: ["`ls .claude/skills/tdd/SKILL.md` exits 0", "LICENSE in .claude/skills/tdd matches upstream byte for byte (cmp exits 0)"], evidence: ["`cmp` output exit 0 for each vendored file"] });
    assert.equal(gateSpec(d, "https://github.com/mattpocock/skills", { facts: facts({ kind: "agent-skill", skills: ["tdd"] }) }).verdict, "pass");
  });

  test("the writer is told the new rules", () => {
    const p = writerPrompt({ repo: "o/harbor-edge", repoRules: "", session: "S6", source: { url: "https://x", title: "x" },
      card: { title: "x", summary: "", insights: [], proposal: "", acceptance: [], evidence: [], effort: "S", lane: "engine" } });
    assert.match(p, /Vendor SKILL\.md folders only when SOURCE FACTS lists skills/);
    assert.match(p, /Never require edits to \.github\/workflows, deploy\.yml or secrets/);
    assert.match(p, /git diff or cat alone is not evidence/);
  });
});

describe("repo routing (639C): a card that names its repo builds there", () => {
  const repos = ["connordmcneely96/Nexus-Prime-AI-OS", "connordmcneely96/harbor-edge"];
  test("H-512WNB 'Add /_edge/version route in harbor-edge' → harbor-edge", () => {
    assert.equal(repoNamedIn("Add /_edge/version route in harbor-edge", repos), "connordmcneely96/harbor-edge");
    assert.equal(repoNamedIn("Implement /_edge/version route in `harbor-edge`", repos), "connordmcneely96/harbor-edge");
  });
  test("'in NEXUS Prime' and unrelated text name no repo (the default applies)", () => {
    assert.equal(repoNamedIn("Implement Run Ledger for NEXUS Prime", repos), null);
    assert.equal(repoNamedIn("harbor-edge-like tooling for teams", repos), null);
  });
});

import { adoptMode } from "../src/source-facts.ts";
import { renderSpec } from "../src/spec.ts";

describe("value first (639D): adoption mode by code, a value line, and the 9 Nov audit's sources", () => {
  test("skill packs are vendored, even when the repo is also an app (Scrapling, api-anything)", () => {
    assert.equal(adoptMode(facts({ kind: "agent-skill", skills: ["Scrapling-Skill"], files: ["Dockerfile", "pyproject.toml", "agent-skill"] })).mode, "vendor-skills");
    assert.equal(adoptMode(facts({ kind: "agent-skill", skills: ["api-anything"], files: ["package.json", "skills"] })).mode, "vendor-skills");
  });
  test("an MCP server is connected; a Docker/Python app is connected to a running instance; an npm package is used; a page is learned from", () => {
    assert.equal(adoptMode(facts({ kind: "mcp-server" })).mode, "connect-mcp");
    assert.equal(adoptMode(facts({ kind: "repo", files: ["Dockerfile", "apps", "Cargo.toml"] })).mode, "connect-instance");
    assert.equal(adoptMode(facts({ kind: "package", files: ["pyproject.toml"], install: ["pip install khoj"] })).mode, "connect-instance");
    assert.equal(adoptMode(facts({ kind: "package", packages: ["zod"], files: ["package.json"] })).mode, "use-package");
    assert.equal(adoptMode(facts({ kind: "page" })).mode, "learn-from");
    assert.equal(adoptMode(facts({ kind: "sign-in-wall" })).mode, "none");
    assert.equal(adoptMode(facts({ kind: "github-org" })).mode, "pick-project");
  });
  test("the writer sees the mode in SOURCE FACTS and is told to put value first", () => {
    const p = writerPrompt({ repo: "o/harbor-edge", repoRules: "", session: "S6", source: { url: "https://x", title: "x" }, facts: facts({ kind: "agent-skill", skills: ["api-anything"] }),
      card: { title: "x", summary: "", insights: [], proposal: "", acceptance: [], evidence: [], effort: "S", lane: "engine" } });
    assert.match(p, /ADOPTION MODE \(decided by code; write the spec inside it\): vendor-skills/);
    assert.match(p, /VALUE FIRST/);
    assert.match(p, /"value": string/);
  });
  test("a writer draft with no value line fails; the card's own fallback draft is not held to it", () => {
    const d = draft({ value: "" });
    const f = facts({ kind: "page" });
    assert.match(hard(gateSpec(d, "https://example.com/a", { facts: f })), /no value line/);
    assert.doesNotMatch(hard(gateSpec(d, "https://example.com/a", { facts: f, requireValue: false })), /no value line/);
  });
  test("api-anything as a one-line registry entry fails; vendoring its skill passes (the audit's fix)", () => {
    const f = facts({ kind: "agent-skill", repo: "goodnight000/api-anything", skills: ["api-anything"], license: "MIT" });
    const registry = draft({ title: "Register api-anything as a Fabric adapter node", acceptance: ["`npm run check` exits 0 with NP-FABRIC-API-ANYTHING in nodes.yaml", "reuse-map.md has an api-anything row"] });
    assert.match(hard(gateSpec(registry, "https://github.com/goodnight000/api-anything", { facts: f })), /vendor-skills|SKILL\.md folders/);
    const vendor = draft({ title: "Vendor the api-anything skill", value: "Builders in harbor-edge and Nexus can turn a website into a typed API client when a card needs one.",
      acceptance: ["`.claude/skills/api-anything/SKILL.md` is byte-identical to upstream at the pinned commit (cmp exits 0)", "`.claude/skills/api-anything/LICENSE` is the upstream MIT license"],
      evidence: ["`cmp` exit 0 for each vendored file and the pinned commit SHA"] });
    assert.equal(gateSpec(vendor, "https://github.com/goodnight000/api-anything", { facts: f }).verdict, "pass", hard(gateSpec(vendor, "https://github.com/goodnight000/api-anything", { facts: f })));
  });
  test("the thread shows the value line first", () => {
    const out = renderSpec(draft({ title: "T", value: "We gain X in Harbor's intake agent." }), { verdict: "pass", findings: [], version: "spec-gate-v4" }, "o/harbor-edge", { url: "https://x", title: "x" }, (s) => s);
    assert.match(out, /\*\*Value:\*\* We gain X in Harbor's intake agent\./);
  });
});
