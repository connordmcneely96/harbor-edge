---
type: spec
title: "Integrate Matt Pocock's Skills into NEXUS Prime"
created: 2026-11-06
source: "[[sources/2026-11-05-integrate-matt-pocock-s-skills-into-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Matt Pocock's Skills into NEXUS Prime** · builds in **harbor-edge** · effort M

Vendor Matt Pocock's skills into .claude/skills at a pinned commit, adopting the MIT-licensed SKILL.md folders without wrapping or routing.

**Acceptance criteria**
- [ ] File .claude/skills/README.md exists and contains the MIT license text from mattpocock/skills
- [ ] Command 'npx skills@latest add mattpocock/skills -a claude' runs in setup.sh and completes without error
- [ ] File .claude/skills/SKILL.md exists and contains content from mattpocock/skills
- [ ] File setup.sh contains 'npx skills@latest add mattpocock/skills -a claude' in the correct position
- [ ] File .github/workflows/deploy.yml includes 'HARBOR_INTERNAL_KEY' in the environment

**Evidence the PR must attach**
- Output of 'cat .claude/skills/README.md' showing MIT license text
- Output of 'grep "npx skills@latest add" setup.sh' confirming the command is present
- Output of 'ls -l .claude/skills' showing SKILL.md exists

**Out of scope**
- Creating new routes or API endpoints
- Modifying existing workflows beyond setup.sh
- Adding npm dependencies

**Source:** [GitHub - mattpocock/skills: Skills for Real Engineers. Straight from my .agents directory.](https://github.com/mattpocock/skills)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
