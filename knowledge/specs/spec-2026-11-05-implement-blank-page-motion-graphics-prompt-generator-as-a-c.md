---
type: spec
title: "Vendor blank-page skill into NEXUS Prime"
created: 2026-11-07
source: "[[sources/2026-11-05-implement-blank-page-motion-graphics-prompt-generator-as-a-c]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Vendor blank-page skill into NEXUS Prime** · builds in **harbor-edge** · effort S

Vendor the blank-page skill from StewdioAI/blank-page into .claude/skills/blank-page at a pinned commit, preserving MIT license and structure.

**Acceptance criteria**
- [ ] File .claude/skills/blank-page/SKILL.md exists and matches the source at the pinned commit.
- [ ] File .claude/skills/blank-page/agents/openai.yaml exists and matches the source at the pinned commit.
- [ ] File .claude/skills/blank-page/references/examples.md exists and matches the source at the pinned commit.
- [ ] Directory .claude/skills/blank-page/references exists and contains files matching the source at the pinned commit.

**Evidence the PR must attach**
- Output of `git diff -- .claude/skills/blank-page` showing no changes from the pinned commit.
- Output of `find .claude/skills/blank-page -type f -exec sha256sum {} +` to verify file hashes match the source.

**Out of scope**
- Implementing a registry entry for the skill
- Creating an adapter or wrapper for the skill
- Integrating the skill with AI agents

**Source:** [GitHub - StewdioAI/blank-page: A repository for expand-motion · GitHub](https://github.com/StewdioAI/blank-page)

🟢 Spec gate: pass (spec-gate-v2)
