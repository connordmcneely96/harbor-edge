---
type: spec
title: "Register 'blank-page' as a motion graphics capability in NP-FABRIC-REGISTRY"
created: 2026-11-05
source: "[[sources/2026-11-05-implement-blank-page-motion-graphics-prompt-generator-as-a-c]]"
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

📝 **Spec draft — Register 'blank-page' as a motion graphics capability in NP-FABRIC-REGISTRY** · builds in **harbor-edge** · effort M

Register the 'blank-page' repository as a motion graphics capability in the NEXUS Prime tool fabric, ensuring it has a registry entry with metadata.

**Acceptance criteria**
- [ ] File 'np-fabric-registry.json' exists and contains an entry for 'blank-page' with name, description, and type.
- [ ] The registry entry includes a 'source' field pointing to 'https://github.com/StewdioAI/blank-page'.
- [ ] The 'type' field in the registry entry is 'motion-graphics'.

**Evidence the PR must attach**
- Output of 'cat np-fabric-registry.json' showing the 'blank-page' entry.
- URL 'https://github.com/StewdioAI/blank-page' as the source for the capability.

**Out of scope**
- Implementing the adapter or conformance tests for 'blank-page'.
- Connecting 'blank-page' to AI agents or motion design tools.

**Source:** [GitHub - StewdioAI/blank-page: A repository for expand-motion · GitHub](https://github.com/StewdioAI/blank-page)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
