---
type: spec
title: "Register Stewdio in NEXUS Prime capability registry"
created: 2026-11-05
source: "[[sources/2026-11-05-add-stewdio-as-a-motion-graphics-capability-in-the-nexus-pri]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Register Stewdio in NEXUS Prime capability registry** · builds in **harbor-edge** · effort M

Register Stewdio as a motion graphics capability in the NEXUS Prime registry with a valid schema and metadata.

**Acceptance criteria**
- [ ] File 'registry/stewdio.json' exists with a valid capability schema
- [ ] File 'registry/stewdio.json' includes 'name', 'type', 'description', and 'icon' fields
- [ ] File 'registry/stewdio.json' includes 'integration' and 'parameters' fields
- [ ] File 'registry/stewdio.json' includes 'conformance' and 'policies' fields

**Evidence the PR must attach**
- Output of 'git diff --name-only | grep registry/stewdio.json'
- Output of 'cat registry/stewdio.json | jq .name'
- Output of 'cat registry/stewdio.json | jq .type'
- Output of 'cat registry/stewdio.json | jq .description'

**Out of scope**
- Creating an adapter for Stewdio
- Implementing conformance tests
- Integrating with LLM subscriptions

**Source:** [Stewdio — A new way to make motion graphics](https://stewdio.ai)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
