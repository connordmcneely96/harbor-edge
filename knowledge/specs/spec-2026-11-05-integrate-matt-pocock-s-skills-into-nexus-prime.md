---
type: spec
title: "Vendor Matt Pocock's Skills into NEXUS Prime"
created: 2026-11-06
source: "[[sources/2026-11-05-integrate-matt-pocock-s-skills-into-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Vendor Matt Pocock's Skills into NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Vendor the SKILL.md folders from mattpocock/skills into .claude/skills at a pinned commit, preserving the MIT license and mapping them to the pipeline in AGENTS.md.

**Acceptance criteria**
- [ ] A directory .claude/skills exists with SKILL.md folders from mattpocock/skills at a pinned commit.
- [ ] The MIT license file is present in .claude/skills.
- [ ] AGENTS.md references the new skill nodes without changes to existing nodes.
- [ ] The 'npm run check' command passes without errors related to the new skill integration.

**Evidence the PR must attach**
- Output of 'ls -R .claude/skills' showing SKILL.md folders.
- Output of 'cat .claude/skills/LICENSE' confirming MIT license.
- Diff of AGENTS.md showing new skill references.
- Output of 'npm run check' confirming no errors.

**Out of scope**
- Creating new nodes in architecture/nodes.yaml
- Modifying existing agent pipelines
- Adding new workflows or deployment configurations

**Source:** [GitHub - mattpocock/skills: Skills for Real Engineers. Straight from my .agents directory.](https://github.com/mattpocock/skills)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • effort M: expect a larger PR
