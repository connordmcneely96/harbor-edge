---
type: spec
title: "Register 'blank-page' as a capability in NP-FABRIC-REGISTRY"
created: 2026-11-05
source: "[[sources/2026-11-05-implement-blank-page-motion-graphics-prompt-generator-as-a-c]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Register 'blank-page' as a capability in NP-FABRIC-REGISTRY** · builds in **Nexus-Prime-AI-OS** · effort S

Register the 'blank-page' motion graphics prompt generator in the NEXUS Prime registry with metadata, enabling it to be used as a capability.

**Acceptance criteria**
- [ ] File 'architecture/nodes.yaml' contains a new node for 'blank-page' with ID NP-BLANK-PAGE-001
- [ ] Node metadata includes 'type': 'capability', 'source': 'https://github.com/StewdioAI/blank-page', 'description': 'Generates motion graphics prompts from one-liners'
- [ ] Node is listed in 'docs/02-architecture/system-map.md' after regeneration
- [ ] Command 'npm run check' exits 0 without errors related to the new node

**Evidence the PR must attach**
- Output of 'cat architecture/nodes.yaml' showing the new node
- Output of 'npm run check' with no errors
- URL to 'docs/02-architecture/system-map.md' showing the new node

**Out of scope**
- Implementing the adapter or conformance tests
- Integrating with external platforms like are.na or Sketchfab
- Connecting to AI agents like Claude Code

**Source:** [GitHub - StewdioAI/blank-page: A repository for expand-motion · GitHub](https://github.com/StewdioAI/blank-page)

🟢 Spec gate: pass (spec-gate-v1)
