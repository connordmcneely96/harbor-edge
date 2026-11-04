---
type: spec
title: "Integrate Craft Anything reverse-engineering into NEXUS Prime"
created: 2026-11-03
source: "[[sources/2026-11-03-integrate-reverse-engineering-and-software-recreation-capabi]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Craft Anything reverse-engineering into NEXUS Prime** · builds in **harbor-edge** · effort M

Add basic integration for reverse-engineering capabilities from Craft Anything into NEXUS Prime via CLI and MCP tools.

**Acceptance criteria**
- [ ] A new file 'src/craft-anything.ts' is created with a basic CLI interface for reverse-engineering
- [ ] A route '/_intake/craft' is added to handle CLI commands from MCP
- [ ] The 'setup.sh' script includes the new 'craft-anything.ts' file in the Harbor container
- [ ] A test script 'test-craft-anything.sh' is added to verify CLI command execution

**Evidence the PR must attach**
- Output from 'test-craft-anything.sh' showing successful CLI command execution
- A PR comment with a link to the 'src/craft-anything.ts' file
- A screenshot of the '/_intake/craft' route in the Harbor Worker logs

**Out of scope**
- WebAssembly integration
- Full four-step process implementation
- AI agent integration beyond CLI

**Source:** [GitHub - storytold/craft-anything: Craft Anything: understand how any software works, and ](https://github.com/storytold/craft-anything)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
