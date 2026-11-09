---
type: spec
title: "Integrate ScrollLaunch Copy-Paste Prompts into NEXUS AI Gateway"
created: 2026-11-08
source: "[[sources/2026-11-08-integrate-copy-paste-prompts-into-nexus-prime-ai-gateway]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-MESH-GATEWAY]]", "[[NP-GROK-TEMPLATES]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate ScrollLaunch Copy-Paste Prompts into NEXUS AI Gateway** · builds in **Nexus-Prime-AI-OS** · effort M

Add support for ScrollLaunch prompts to NEXUS Prime AI Gateway, enabling agents to apply prompts directly to codebases.

**Acceptance criteria**
- [ ] A new file 'scrolllaunch-prompts.ts' is created in the gateway module with a function to fetch and apply prompts.
- [ ] A route '/api/scrolllaunch/prompt' is added to handle prompt requests and return a JSON structure with the prompt content.
- [ ] A command 'npm run verify:scrolllaunch' is added to check that the prompt integration is correctly registered in the system map.
- [ ] The 'nodes.yaml' file includes a new node 'NP-SCROLLLAUNCH-PROMPTS' with a description of the integration.

**Evidence the PR must attach**
- Output of 'npm run verify:scrolllaunch' showing no errors.
- A test file 'scrolllaunch-prompts.test.ts' that imports and calls the prompt function.
- A screenshot of the 'nodes.yaml' file showing the new node.

**Out of scope**
- Implementing the actual prompt logic for SEO or launch tasks.
- Connecting to ScrollLaunch's backend or API for dynamic prompt fetching.
- Creating UI components to display prompts to users.

**Source:** [Copy-Paste Prompts for Claude Code & Cursor \| ScrollLaunch](https://scrolllaunch.com/prompts)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • effort M: expect a larger PR
