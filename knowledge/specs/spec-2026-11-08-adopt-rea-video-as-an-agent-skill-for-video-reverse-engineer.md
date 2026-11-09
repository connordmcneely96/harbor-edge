---
type: spec
title: "Adopt rea-video as an agent skill for video reverse-engineering"
created: 2026-11-08
source: "[[sources/2026-11-08-adopt-rea-video-as-an-agent-skill-for-video-reverse-engineer]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-SKILLS]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Adopt rea-video as an agent skill for video reverse-engineering** · builds in **harbor-edge** · effort M

Vendore the rea-video SKILL.md folders at a pinned commit to integrate video reverse-engineering as an agent skill.

**Acceptance criteria**
- [ ] A directory named 'rea-video' is added to the repo with SKILL.md folders from a pinned commit of the source repo
- [ ] The LICENSE file from the source repo is included in the 'rea-video' directory
- [ ] The 'rea-video' directory contains the same SKILL.md structure as the source repo
- [ ] The 'setup.sh' script includes the 'rea-video' directory in the HARBOR_EOF block

**Evidence the PR must attach**
- Output of 'ls -R rea-video' showing SKILL.md folders
- Content of 'rea-video/LICENSE' matching the source repo's license
- A line in 'setup.sh' that embeds 'rea-video' between HARBOR_EOF markers

**Out of scope**
- Integrating with AI models like Gemini or Doubao
- Creating a full workflow for video analysis
- Testing with sample videos

**Source:** [GitHub - JuneYaooo/rea-video: Reverse-engineer any video, shot by shot: filmed, AI-generat](https://github.com/juneyaooo/rea-video)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • effort M: expect a larger PR
