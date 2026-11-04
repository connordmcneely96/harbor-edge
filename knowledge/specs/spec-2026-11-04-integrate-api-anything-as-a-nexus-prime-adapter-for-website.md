---
type: spec
title: "Register 'api-anything' as NEXUS Fabric adapter node"
created: 2026-11-04
source: "[[sources/2026-11-04-integrate-api-anything-as-a-nexus-prime-adapter-for-website]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]", "[[NP-FABRIC-MCP-IN]]", "[[NP-FABRIC-REGISTRY]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Register 'api-anything' as NEXUS Fabric adapter node** · builds in **Nexus-Prime-AI-OS** · effort M

Register the 'api-anything' project as a NEXUS Fabric adapter node with metadata and versioning in the registry.

**Acceptance criteria**
- [ ] File 'architecture/nodes.yaml' contains a new node for 'api-anything' with metadata and versioning.
- [ ] Command 'npm run check' passes without errors related to the new node.
- [ ] File 'docs/02-architecture/system-map.md' is regenerated and includes the 'api-anything' node.

**Evidence the PR must attach**
- Output of 'npm run check' confirming no errors.
- Diff of 'architecture/nodes.yaml' showing the new 'api-anything' node.
- Generated 'docs/02-architecture/system-map.md' including the new node.

**Out of scope**
- Implementing MCP protocol compliance
- Self-healing mechanism implementation
- Secret management and decentralized catalog integration

**Source:** [GitHub - goodnight000/api-anything: Turn any website into an API your agent can call. Lear](https://github.com/goodnight000/api-anything)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
