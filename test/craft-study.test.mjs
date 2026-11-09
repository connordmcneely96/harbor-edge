// 639I · Craft Anything study step (scripts/craft-study.mjs) and its wiring for cards and builders.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { STUDY_TOOLS, designSection, mcpClient, sourceUrl, studyUrl, summarize } from "../scripts/craft-study.mjs";

describe("which pages may be studied", () => {
  test("public http(s) only; no credentials, local or private addresses", () => {
    assert.equal(studyUrl("https://example.com/a"), "https://example.com/a");
    for (const bad of ["ftp://x.com", "https://u:p@x.com", "http://localhost:3000", "http://127.0.0.1", "http://10.0.0.5", "http://192.168.1.1", "http://172.16.0.1", "http://169.254.169.254/latest", "http://[::1]/", "https://box.internal", "not a url", ""]) {
      assert.equal(studyUrl(bad), null, bad);
    }
  });
  test("the card's link comes from the issue's **Source:** line", () => {
    assert.equal(sourceUrl("intro\n**Source:** [OpenSEO](https://github.com/every-app/open-seo) · more"), "https://github.com/every-app/open-seo");
    assert.equal(sourceUrl("**Source:** [x](http://127.0.0.1/admin)"), null);
    assert.equal(sourceUrl("Source: https://example.com"), null);
    assert.equal(sourceUrl(undefined), null);
  });
});

describe("MCP client", () => {
  test("only the three study tools may be called", async () => {
    assert.deepEqual(STUDY_TOOLS, ["web_site_open", "web_site_capture", "core_report_write"]);
    const child = { stdin: new PassThrough(), stdout: new PassThrough() };
    const m = mcpClient(child);
    await assert.rejects(m.call("runtime_program_run", {}), /refused/);
    await assert.rejects(m.call("rebuild_start", {}), /refused/);
  });
  test("speaks newline JSON-RPC and parses a tool's JSON text", async () => {
    const child = { stdin: new PassThrough(), stdout: new PassThrough() };
    const sent = [];
    child.stdin.on("data", (b) => {
      for (const l of String(b).split("\n").filter(Boolean)) {
        const msg = JSON.parse(l);
        sent.push(msg);
        if (msg.method === "initialize") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26" } }) + "\n");
        if (msg.method === "tools/call") child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify({ id: "ev_1", result: { title: "T" } }) }] } }) + "\n");
      }
    });
    const m = mcpClient(child);
    await m.init();
    const r = await m.call("web_site_open", { url: "https://example.com" });
    assert.equal(r.result.title, "T");
    assert.deepEqual(sent.map((s) => s.method), ["initialize", "notifications/initialized", "tools/call"]);
    assert.equal(sent[2].params.name, "web_site_open");
  });
  test("a tool error surfaces as a thrown message", async () => {
    const child = { stdin: new PassThrough(), stdout: new PassThrough() };
    child.stdin.on("data", (b) => {
      const msg = JSON.parse(String(b).trim().split("\n").pop());
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { isError: true, content: [{ type: "text", text: "page didn't load" }] } }) + "\n");
    });
    await assert.rejects(mcpClient(child).call("web_site_open", {}), /page didn't load/);
  });
});

describe("summary", () => {
  test("names the page, counts and evidence ids; design section is lifted from the capture notes", () => {
    const s = summarize("https://x.com", { id: "ev_abcdef1234567890", result: { facts: { title: "X", links: 3, forms: 1, images: 2 } } }, { id: "ev_ffff", result: { output_directory: "/t" } });
    assert.match(s, /clean room/);
    assert.match(s, /Title: X/);
    assert.match(s, /Links: 3 · Forms: 1 · Images: 2/);
    assert.match(s, /ev_abcdef123456/);
    const d = designSection("# Capture\n\n## Design at a glance\n\n- Fonts: `Inter`\n\n## Layout at each width\n\nx");
    assert.match(d, /### Design at a glance/);
    assert.match(d, /Inter/);
    assert.doesNotMatch(d, /Layout/);
  });
});

describe("wiring", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const action = readFileSync(".github/actions/craft-anything/action.yml", "utf8");
  const study = readFileSync(".github/workflows/craft-study.yml", "utf8");
  const builder = readFileSync(".github/workflows/claude.yml", "utf8");
  test("the CLI is pinned with a checksum, verified before use", () => {
    assert.match(pkg.config.craftAnythingCli, /^\d+\.\d+\.\d+$/);
    assert.match(pkg.config.craftAnythingSha256, /^[0-9a-f]{64}$/);
    assert.match(action, /sha256sum -c -/);
    assert.ok(action.indexOf("sha256sum -c") < action.indexOf("tar -xzf"), "checksum before unpacking");
  });
  test("cards: runs on Harbor's build issues from trusted authors, comments the summary, uses no secrets", () => {
    assert.match(study, /issues:\n    types: \[opened\]/);
    assert.match(study, /author_association/);
    assert.match(study, /\*\*Source:\*\*/);
    assert.match(study, /ISSUE_BODY: \$\{\{ github\.event\.issue\.body \}\}/);
    assert.doesNotMatch(study, /run: [^\n]*\$\{\{ github\.event\.issue\.body/);
    assert.doesNotMatch(study, /secrets\./);
    assert.match(study, /gh issue comment/);
  });
  test("builders: Craft Anything is an MCP server in clean room, and only study tools are allowed", () => {
    assert.match(builder, /uses: \.\/\.github\/actions\/craft-anything/);
    assert.match(builder, /"craft-anything":\{"command":"craft-anything-cli","args":\[[^\]]*"--clean-room"/);
    assert.match(builder, /--mcp-config \$\{\{ runner\.temp \}\}\/mcp\.json/);
    const allowed = [...builder.matchAll(/mcp__craft-anything__(\w+)/g)].map((m) => m[1]);
    assert.ok(allowed.length >= 3);
    assert.deepEqual(allowed.filter((t) => !/^(web_|core_(target_triage|evidence_|report_write))/.test(t)), []);
    assert.ok(!allowed.some((t) => /runtime|frida|adb|rebuild|standin|walkthrough_record/.test(t)));
  });
});
