---
type: spec
title: "Vendore Mem0 SKILL.md folders for memory layer integration"
created: 2026-11-08
source: "[[sources/2026-11-08-adopt-mem0-as-the-memory-layer-for-ai-agents]]"
session: "[[S6]]"
nodes: ["[[NP-MEMORY]]", "[[NP-MEMORY-WORKING]]", "[[NP-MEMORY-TRACE]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Vendore Mem0 SKILL.md folders for memory layer integration** · builds in **Nexus-Prime-AI-OS** · effort S

Integrate Mem0 as a memory layer by vendoring its SKILL.md folders at a pinned commit, following the repo's reuse policy and preserving the Apache-2.0 license.

**Acceptance criteria**
- [ ] A new directory 'skills/mem0' exists with SKILL.md folders from mem0ai/mem0 at a pinned commit
- [ ] The LICENSE file in 'skills/mem0' matches Apache-2.0
- [ ] The 'npm run check' command passes without errors related to the new SKILL.md content
- [ ] The 'architecture/nodes.yaml' file includes a new node 'NP-MEM0' with a reference to the vendored SKILL.md

**Evidence the PR must attach**
- Output of 'ls -R skills/mem0' showing SKILL.md folders
- Output of 'cat skills/mem0/LICENSE' to confirm license
- Output of 'npm run check' showing no errors
- Output of 'grep -A 5 NP-MEM0 architecture/nodes.yaml' to confirm node registration

**Out of scope**
- Implementing the actual memory functionality
- Writing integration code for Mem0 in the agent framework
- Testing with a sample agent scenario

**Source:** [GitHub - mem0ai/mem0: The Memory Layer for AI Agents - Drop-in memory infrastructure for A](https://github.com/mem0ai/mem0)

🟢 Spec gate: pass (spec-gate-v2)
