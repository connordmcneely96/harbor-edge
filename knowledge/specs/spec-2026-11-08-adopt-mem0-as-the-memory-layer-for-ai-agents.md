---
type: spec
title: "Adopt Mem0 SKILL.md folders as agent memory layer"
created: 2026-11-08
source: "[[sources/2026-11-08-adopt-mem0-as-the-memory-layer-for-ai-agents]]"
session: "[[S6]]"
nodes: ["[[NP-MEMORY]]", "[[NP-MEMORY-WORKING]]", "[[NP-MEMORY-TRACE]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Adopt Mem0 SKILL.md folders as agent memory layer** · builds in **harbor-edge** · effort S

Vendored SKILL.md folders from mem0ai/mem0 at pinned commit to integrate Mem0 as memory layer for AI agents, keeping license and structure.

**Acceptance criteria**
- [ ] File 'SKILL.md' exists in 'mem0ai/mem0' at pinned commit in repo
- [ ] Directory 'mem0ai/mem0' is vendored under 'skills/mem0' in repo
- [ ] File 'LICENSE' from mem0ai/mem0 is present in repo
- [ ] Commit hash in 'harbor.config.env' matches mem0ai/mem0 commit used for vendoring

**Evidence the PR must attach**
- Output of 'git show <commit-hash>:skills/mem0/LICENSE'
- Output of 'git ls-tree -r <commit-hash> -- skills/mem0'
- Output of 'grep ROWBOAT_REF harbor.config.env'

**Out of scope**
- Implementing Mem0 CLI or SDKs
- Writing integration code for Mem0 features
- Testing agent scenarios with Mem0

**Source:** [GitHub - mem0ai/mem0: The Memory Layer for AI Agents - Drop-in memory infrastructure for A](https://github.com/mem0ai/mem0)

🟢 Spec gate: pass (spec-gate-v2)
