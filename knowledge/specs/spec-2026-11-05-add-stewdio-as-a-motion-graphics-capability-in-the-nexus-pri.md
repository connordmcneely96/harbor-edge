---
type: spec
title: "Register Stewdio as a motion graphics capability in NEXUS Prime"
created: 2026-11-05
source: "[[sources/2026-11-05-add-stewdio-as-a-motion-graphics-capability-in-the-nexus-pri]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Register Stewdio as a motion graphics capability in NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Add Stewdio to the capability registry with a valid schema and metadata, enabling it to be used in NEXUS Prime missions.

**Acceptance criteria**
- [ ] File: architecture/nodes.yaml contains a new node for Stewdio with a valid schema and metadata.
- [ ] Command: npm run check passes without errors related to Stewdio node registration.
- [ ] UI Element: The NEXUS Prime shell displays Stewdio as a registered capability in the tool fabric.

**Evidence the PR must attach**
- Output of 'npm run check' showing no errors for Stewdio node.
- Screenshot of the NEXUS Prime shell showing Stewdio in the tool fabric.
- Content of architecture/nodes.yaml with Stewdio node details.

**Out of scope**
- Creating an adapter for Stewdio integration
- Writing conformance tests for Stewdio
- Implementing user-facing workflows with Stewdio

**Source:** [Stewdio — A new way to make motion graphics](https://stewdio.ai)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
