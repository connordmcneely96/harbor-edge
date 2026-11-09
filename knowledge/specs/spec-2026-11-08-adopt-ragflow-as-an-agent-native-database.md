---
type: spec
title: "Vendored RAGFlow SKILL.md folders at pinned commit"
created: 2026-11-08
source: "[[sources/2026-11-08-adopt-ragflow-as-an-agent-native-database]]"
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

📝 **Spec draft — Vendored RAGFlow SKILL.md folders at pinned commit** · builds in **Nexus-Prime-AI-OS** · effort M

Adopt RAGFlow as an agent-native database by vendoring its SKILL.md folders at a pinned commit, preserving license and structure.

**Acceptance criteria**
- [ ] A directory named 'ragflow' exists in the repo with SKILL.md folders from RAGFlow at a pinned commit
- [ ] The LICENSE file includes Apache-2.0, matching RAGFlow's license
- [ ] The command 'git log --oneline | grep <pinned-commit-hash>' confirms the commit hash in the repo
- [ ] The file 'ragflow/LICENSE' exists and matches the source license

**Evidence the PR must attach**
- Output of 'git log --oneline | grep <pinned-commit-hash>'
- Content of 'ragflow/LICENSE'
- File listing showing 'ragflow/SKILL.md' and subfolders

**Out of scope**
- Integration with other systems or services
- Deployment or runtime configuration
- Testing or usage of RAGFlow's functionality

**Source:** [GitHub - infiniflow/ragflow: RAGFlow is an agent-native database: a Retrieval-Augmented Ge](https://github.com/infiniflow/ragflow)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • effort M: expect a larger PR
