---
type: spec
title: "Integrate Matt Pocock's Skills into NEXUS Prime"
created: 2026-11-05
source: "[[sources/2026-11-05-integrate-matt-pocock-s-skills-into-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Matt Pocock's Skills into NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Add Matt Pocock's skills to NEXUS Prime to improve agent alignment, code quality, and workflow automation.

**Acceptance criteria**
- [ ] A new file 'skills.config.js' is created with a reference to 'mattpocock/skills' in the registry.
- [ ] The 'npm run check' command passes without errors related to the new skill integration.
- [ ] A 'GLOSSARY.md' file is created with key terms from the skills, including 'test-driven development' and 'domain modeling'.
- [ ] The 'docs/02-architecture/system-map.md' is regenerated and includes the new skill nodes.

**Evidence the PR must attach**
- Output of 'npm run check' showing no errors.
- Content of 'GLOSSARY.md' with defined terms from the skills.
- Diff of 'docs/02-architecture/system-map.md' showing new skill nodes added.

**Out of scope**
- Implementing all skills in full
- Automating the entire workflow
- Adding new documentation beyond the glossary

**Source:** [GitHub - mattpocock/skills: Skills for Real Engineers. Straight from my .agents directory.](https://github.com/mattpocock/skills)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
