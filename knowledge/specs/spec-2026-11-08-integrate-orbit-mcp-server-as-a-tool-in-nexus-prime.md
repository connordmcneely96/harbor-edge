---
type: spec
title: "Add Orbit MCP Server as a Tool in NEXUS Prime"
created: 2026-11-08
source: "[[sources/2026-11-08-integrate-orbit-mcp-server-as-a-tool-in-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-MCP-IN]]", "[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Add Orbit MCP Server as a Tool in NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Integrate Orbit's MCP server as a tool within NEXUS Prime to enable AI integration without exposing data externally.

**Acceptance criteria**
- [ ] A new node NP-FABRIC-MCP-IN is added to architecture/nodes.yaml
- [ ] The Orbit MCP server is configured in the system map under the correct namespace
- [ ] The file docs/02-architecture/system-map.md is regenerated and includes the new node
- [ ] The command 'npm run check' exits with 0 status
- [ ] The file .github/workflows/shell.yml includes a deploy step for Orbit

**Evidence the PR must attach**
- Output of 'npm run check' showing no errors
- Diff of architecture/nodes.yaml showing the new NP-FABRIC-MCP-IN node
- Generated docs/02-architecture/system-map.md with the new node included
- Output of 'npm run map' confirming the system map update

**Out of scope**
- Building or modifying the Orbit MCP server itself
- Configuring S3 backups or database integrations
- Setting up mobile app support for Orbit

**Source:** [GitHub - coollabsio/orbit: The only workspace you need. · GitHub](https://github.com/coollabsio/orbit)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
