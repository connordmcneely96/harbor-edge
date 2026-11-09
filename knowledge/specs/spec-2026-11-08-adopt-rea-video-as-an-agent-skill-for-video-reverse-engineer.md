---
type: spec
title: "Adopt rea-video as agent skill for video analysis"
created: 2026-11-08
source: "[[sources/2026-11-08-adopt-rea-video-as-an-agent-skill-for-video-reverse-engineer]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-SKILLS]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Adopt rea-video as agent skill for video analysis** · builds in **Nexus-Prime-AI-OS** · effort M

Vendored rea-video as an agent skill with SKILL.md folders at a pinned commit, integrated into the agent workflow for video analysis.

**Acceptance criteria**
- [ ] File 'skills/rea-video/SKILL.md' exists in the repo
- [ ] Command 'rea-video --help' outputs the CLI help text
- [ ] File 'docs/01-sources/artifacts/rea-video/LICENSE' exists and matches the Apache-2.0 license
- [ ] The skill is listed in 'architecture/nodes.yaml' with type 'skill'

**Evidence the PR must attach**
- Output of 'cat skills/rea-video/SKILL.md'
- Output of 'rea-video --help'
- Output of 'cat docs/01-sources/artifacts/rea-video/LICENSE'
- Output of 'grep -A 5 rea-video architecture/nodes.yaml'

**Out of scope**
- Integration with AI models like Gemini or Doubao
- Implementation of the 'capsule-cinema' tool
- Automating the reverse-engineering workflow with agents

**Source:** [GitHub - JuneYaooo/rea-video: Reverse-engineer any video, shot by shot: filmed, AI-generat](https://github.com/juneyaooo/rea-video)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
