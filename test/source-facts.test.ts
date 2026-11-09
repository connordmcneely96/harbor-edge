// 638Y: cards and specs build on what a link really is. Cases from the 5 Nov audit.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { githubTarget, installLines, packagesIn, packagesNamed, isSignInWall, isCodeDump, githubFacts, pageFacts, factsBlock, type SourceFacts } from "../src/source-facts.ts";
import { gateSpec, writerPrompt, type Draft } from "../src/spec.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("reading a source", () => {
  test("GitHub links: repo, org, and pages that aren't repos", () => {
    assert.deepEqual(githubTarget("https://github.com/mattpocock/skills"), { owner: "mattpocock", name: "skills" });
    assert.deepEqual(githubTarget("https://github.com/StewdioAI/blank-page/tree/main/skills"), { owner: "StewdioAI", name: "blank-page" });
    assert.deepEqual(githubTarget("https://github.com/NVIDIA-NeMo"), { owner: "NVIDIA-NeMo" });
    assert.equal(githubTarget("https://github.com/topics/mcp"), null);
    assert.equal(githubTarget("https://pi.dev/packages/x"), null);
  });
  test("install lines and the packages they add", () => {
    const readme = "Install:\n```bash\n$ npx skills@latest add mattpocock/skills\nnpm i -D @scope/tool@1.2 other\n```\n```\npip install nemo-toolkit\n```";
    assert.deepEqual(installLines(readme), ["npx skills@latest add mattpocock/skills", "npm i -D @scope/tool@1.2 other", "pip install nemo-toolkit"]);
    assert.deepEqual(packagesIn("npm i -D @scope/tool@1.2 other"), ["@scope/tool", "other"]);
    assert.deepEqual(packagesIn("npx skills@latest add mattpocock/skills"), ["skills"]);
    assert.deepEqual(packagesNamed("Run `npm install matt-pocock-skills` and import from 'zod'."), ["matt-pocock-skills", "zod"]);
  });
  test("sign-in walls and app shells are not content", () => {
    assert.equal(isSignInWall("Google AI Studio", "Sign in to continue to Google AI Studio. Continue with Google"), true);
    assert.equal(isSignInWall("Blog", "How we log in users ".repeat(200)), false, "a long article that mentions logging in is content");
    assert.equal(isCodeDump(".btn{color:var(--a);padding:4px;} .x{margin:0;} ".repeat(40)), true);
    assert.equal(isCodeDump("This guide shows how to route models across providers with a small config file. ".repeat(10)), false);
    assert.equal(pageFacts("Google AI Studio", "Sign in. Continue with Google").kind, "sign-in-wall");
  });
  test("a skills repo reads as an agent skill, with its real names", async () => {
    const api: Record<string, unknown> = {
      "/repos/mattpocock/skills": { description: "Skills for Real Engineers", license: { spdx_id: "MIT" }, default_branch: "main" },
      "/repos/mattpocock/skills/git/trees/main?recursive=1": { tree: [
        { path: "README.md", type: "blob" }, { path: "skills/engineering/tdd/SKILL.md", type: "blob" }, { path: "skills/engineering/to-spec/SKILL.md", type: "blob" }, { path: ".claude-plugin/plugin.json", type: "blob" },
      ] },
      "/repos/mattpocock/skills/readme": { content: b64("# Skills\n```bash\nnpx skills@latest add mattpocock/skills\n```") },
    };
    const f = (await githubFacts({ owner: "mattpocock", name: "skills" }, async (p) => { if (p in api) return api[p]; throw new Error("404"); }))!;
    assert.equal(f.kind, "agent-skill");
    assert.deepEqual(f.skills, ["tdd", "to-spec"]);
    assert.deepEqual(f.packages, [], "no package.json: it declares no package");
    assert.equal(f.license, "MIT");
    const block = factsBlock(f);
    assert.match(block, /AGENT SKILL/);
    assert.match(block, /Packages it declares: none/);
  });
});

const draft = (over: Partial<Draft>): Draft => ({
  title: "Adopt the skills", description: "", acceptance: ["`ls .claude/skills/tdd/SKILL.md` exits 0", "AGENTS.md contains a \"Skills\" section"], evidence: ["command output"],
  contracts: "", out_of_scope: [], effort: "S", touches_deploy_config: false, split_suggestion: "",
  value: "Builders in this repo get the tdd skill when they write tests for Harbor's intake agent.", ...over,
});
const skillFacts: SourceFacts = { kind: "agent-skill", repo: "mattpocock/skills", packages: [], install: ["npx skills@latest add mattpocock/skills"], skills: ["tdd"], files: [], excerpt: "" };

describe("spec gate v2 (638Y)", () => {
  test("the 5 Nov spec fails: invented package and a skill wrapped in code", () => {
    const bad = draft({ title: "Integrate Matt Pocock's skills", description: "Add the matt-pocock-skills npm package and a /_intake/skills route.", acceptance: ["`npm install matt-pocock-skills` succeeds", "GET /_intake/skills returns 200"] });
    const g = gateSpec(bad, "https://github.com/mattpocock/skills", { facts: skillFacts, repoPackages: ["wrangler"] });
    assert.equal(g.verdict, "fail");
    assert.ok(g.findings.some((x) => x.level === "hard" && /matt-pocock-skills/.test(x.text)));
    assert.ok(g.findings.some((x) => x.level === "hard" && /agent skill/.test(x.text)));
  });
  test("a spec that vendors the skills passes", () => {
    const g = gateSpec(draft({ description: "Copy tdd and to-spec into .claude/skills/ at a pinned commit with the MIT license." }), "https://github.com/mattpocock/skills", { facts: skillFacts });
    assert.equal(g.verdict, "pass", JSON.stringify(g.findings));
  });
  test("packages the repo already uses, or the source ships, are fine", () => {
    const d = draft({ description: "Vendor into .claude/skills/. Validate with zod; run `npx skills@latest add mattpocock/skills` to compare." });
    assert.equal(gateSpec(d, "https://github.com/mattpocock/skills", { facts: skillFacts, repoPackages: ["zod"] }).verdict, "pass");
  });
  test("an unreadable source can't be specced; without facts the gate behaves as v1", () => {
    assert.equal(gateSpec(draft({}), "https://aistudio.google.com/apps", { facts: { kind: "sign-in-wall", packages: [], install: [], skills: [], files: [], excerpt: "" } }).verdict, "fail");
    assert.equal(gateSpec(draft({ description: "npm install anything" }), "https://example.com").verdict, "pass");
  });
  test("the writer sees the facts and the excerpt, and is told not to invent", () => {
    const p = writerPrompt({ repo: "o/harbor-edge", repoRules: "", session: "S6", card: { title: "t", summary: "s", insights: [], proposal: "p", acceptance: [], evidence: [], effort: "S", lane: "engine" }, source: { url: "u", title: "t" }, facts: { ...skillFacts, excerpt: "# Skills README" } });
    assert.match(p, /SOURCE FACTS/);
    assert.match(p, /# Skills README/);
    assert.match(p, /Never invent a package/);
  });
});
