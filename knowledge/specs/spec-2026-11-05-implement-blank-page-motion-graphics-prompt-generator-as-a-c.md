---
type: spec
title: "Vendor 'blank-page' skill into NEXUS Prime"
created: 2026-11-07
source: "[[sources/2026-11-05-implement-blank-page-motion-graphics-prompt-generator-as-a-c]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Vendor 'blank-page' skill into NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort S

Vendor the 'blank-page' skill from StewdioAI/blank-page into .claude/skills/blank-page at a pinned commit, keeping the MIT license and structure.

**Acceptance criteria**
- [ ] File '.claude/skills/blank-page/SKILL.md' exists with content from the source
- [ ] File '.claude/skills/blank-page/agents/openai.yaml' exists with content from the source
- [ ] File '.claude/skills/blank-page/references/examples.md' exists with content from the source
- [ ] License file '.claude/skills/blank-page/LICENSE' exists and contains MIT license text
- [ ] Command 'npm run check' exits 0 without errors related to the new skill

**Evidence the PR must attach**
- Output of 'ls -R .claude/skills/blank-page' showing all files
- Output of 'cat .claude/skills/blank-page/LICENSE' showing MIT license

**Out of scope**
- Creating a registry node for the skill
- Implementing an adapter or workflow for the skill
- Integrating the skill with AI agents

**Source:** [GitHub - StewdioAI/blank-page: A repository for expand-motion · GitHub](https://github.com/StewdioAI/blank-page)

🟢 Spec gate: pass (spec-gate-v2)
