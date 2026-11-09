---
type: spec
title: "Integrate Khoj AI as semantic search tool in NEXUS Prime"
created: 2026-11-08
source: "[[sources/2026-11-08-implement-khoj-ai-integration-for-semantic-search-and-docume]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-GRAPH-REGISTRY]]", "[[NP-GRAPH-EVIDENCE]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Khoj AI as semantic search tool in NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Add Khoj AI as a semantic search and document processing component to NEXUS Prime, enabling users to query information from the web or their documents.

**Acceptance criteria**
- [ ] A new node 'NP-KHOJ-SEARCH' is added to architecture/nodes.yaml
- [ ] A command 'npm run khoj:setup' is added to shell/ and runs without error
- [ ] The Khoj CLI is installed as a dependency in package.json
- [ ] A file 'shell/khoj.config.js' is created with basic Khoj configuration
- [ ] The shell/ directory passes 'npm test' and 'npm run build'

**Evidence the PR must attach**
- Output of 'npm run khoj:setup' showing Khoj CLI installation
- Contents of 'architecture/nodes.yaml' with NP-KHOJ-SEARCH entry
- Output of 'npm test' in shell/ showing all tests pass
- Output of 'npm run build' in shell/ showing no errors

**Out of scope**
- Implementing full Khoj agent capabilities
- Connecting to external LLMs like GPT or Llama
- Creating document processing pipelines

**Source:** [GitHub - khoj-ai/khoj: Your AI second brain. Self-hostable. Get answers from the web or yo](https://github.com/khoj-ai/khoj)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
