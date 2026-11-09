---
type: spec
title: "Adopt RAGFlow as an agent-native database"
created: 2026-11-08
source: "[[sources/2026-11-08-adopt-ragflow-as-an-agent-native-database]]"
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

📝 **Spec draft — Adopt RAGFlow as an agent-native database** · builds in **harbor-edge** · effort S

Vendoring RAGFlow's SKILL.md folders at a pinned commit to integrate it as an agent-native database without wrapping in an adapter or registry node.

**Acceptance criteria**
- [ ] A new directory 'ragflow/skill' exists with SKILL.md folders from RAGFlow at a pinned commit
- [ ] The LICENSE file from RAGFlow is included and matches the Apache-2.0 license
- [ ] No new bindings, workflow changes, or secrets are added to harbor.config.env
- [ ] The file 'setup.sh' is updated to include the new 'ragflow/skill' directory

**Evidence the PR must attach**
- Output of 'ls -R ragflow/skill' showing SKILL.md folders from RAGFlow
- Output of 'cat ragflow/LICENSE' showing Apache-2.0 license
- Output of 'grep -r "ragflow/skill" setup.sh' confirming inclusion

**Out of scope**
- Integrating RAGFlow's backend services or APIs
- Modifying existing agent workflows to use RAGFlow
- Adding Docker or runtime dependencies

**Source:** [GitHub - infiniflow/ragflow: RAGFlow is an agent-native database: a Retrieval-Augmented Ge](https://github.com/infiniflow/ragflow)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
