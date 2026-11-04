---
type: spec
title: "Integrate Craft Anything reverse-engineering capabilities into NEXUS Prime"
created: 2026-11-03
source: "[[sources/2026-11-03-integrate-reverse-engineering-and-software-recreation-capabi]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Craft Anything reverse-engineering capabilities into NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Add a basic reverse-engineering node to NEXUS Prime using Craft Anything's CLI and MCP tools, supporting the Study → Build → Check → Ready workflow.

**Acceptance criteria**
- [ ] A new node NP-CRAFT-ANYTHING-REVERSE is added to architecture/nodes.yaml
- [ ] The file shell/src/craft-anything.ts is created with a CLI wrapper for Craft Anything
- [ ] A test file shell/test/craft-anything.test.ts is created with a mocked CLI command
- [ ] The command 'npm run craft:analyze' runs without error and outputs 'Craft Anything CLI initialized'

**Evidence the PR must attach**
- Output of 'npm run craft:analyze' showing CLI initialization
- Content of architecture/nodes.yaml with NP-CRAFT-ANYTHING-REVERSE entry
- Test name shell/test/craft-anything.test.ts

**Out of scope**
- WebAssembly integration
- Full four-step process implementation
- Browser-based reverse-engineering
- Integration with Hume AI or Cloudflare Agents

**Source:** [GitHub - storytold/craft-anything: Craft Anything: understand how any software works, and ](https://github.com/storytold/craft-anything)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
