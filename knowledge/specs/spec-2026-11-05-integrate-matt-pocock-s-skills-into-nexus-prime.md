---
type: spec
title: "Integrate Matt Pocock's Skills into NEXUS Prime"
created: 2026-11-05
source: "[[sources/2026-11-05-integrate-matt-pocock-s-skills-into-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Matt Pocock's Skills into NEXUS Prime** · builds in **harbor-edge** · effort M

Add Matt Pocock's skills to the NEXUS Prime environment for improved agent alignment and productivity.

**Acceptance criteria**
- [ ] A new file 'skills.config.ts' is added with Matt Pocock's skill configurations.
- [ ] A command 'npm run setup-matt-pocock-skills' is added to setup.sh and runs without error.
- [ ] The 'GLOSSARY.md' file is updated with key terms from Matt Pocock's skills.
- [ ] A new route '/_intake/skills' is added to src/intake.ts and returns 200 OK.
- [ ] The 'package.json' includes a new 'matt-pocock-skills' dependency.
- [ ] The 'setup.sh' script embeds the new 'skills.config.ts' file.

**Evidence the PR must attach**
- Output of 'npm run setup-matt-pocock-skills' from GitHub Actions workflow.
- Response from GET '/_intake/skills' via curl or browser.
- Commit diff showing 'skills.config.ts' and 'GLOSSARY.md' changes.
- Output of 'node scripts/check-embeds.mjs' confirming new file is embedded.

**Out of scope**
- Implementing all skills in full
- Connecting to external APIs for skill execution
- Adding skill-specific UI components

**Source:** [GitHub - mattpocock/skills: Skills for Real Engineers. Straight from my .agents directory.](https://github.com/mattpocock/skills)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
