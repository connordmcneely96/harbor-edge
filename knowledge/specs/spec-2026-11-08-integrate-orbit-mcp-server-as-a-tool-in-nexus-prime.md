---
type: spec
title: "Integrate Orbit MCP Server as a Tool in NEXUS Prime"
created: 2026-11-08
source: "[[sources/2026-11-08-integrate-orbit-mcp-server-as-a-tool-in-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-MCP-IN]]", "[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Orbit MCP Server as a Tool in NEXUS Prime** · builds in **harbor-edge** · effort M

Add Orbit's MCP server as a tool in NEXUS Prime, ensuring it runs securely within the system without exposing data externally.

**Acceptance criteria**
- [ ] A new file `src/orbit-mcp.ts` is created with the MCP server configuration
- [ ] The file `harbor.config.env` includes a `ORBIT_MCP_URL` environment variable
- [ ] A new route `/_intake/orbit` is added to `src/intake.ts` for MCP server integration
- [ ] The file `setup.sh` includes the new `src/orbit-mcp.ts` in the embedded files list
- [ ] The `deploy.yml` workflow includes a new step to build and deploy Orbit's MCP server
- [ ] The `package.json` includes a new script `start-orbit` for running the MCP server

**Evidence the PR must attach**
- Output of `git diff src/orbit-mcp.ts` showing the new file
- Output of `git diff harbor.config.env` showing the new `ORBIT_MCP_URL`
- Output of `git diff src/intake.ts` showing the new route `/_intake/orbit`
- Output of `git diff setup.sh` showing the new embedded file
- Output of `git diff .github/workflows/deploy.yml` showing the new deployment step
- Output of `git diff package.json` showing the new `start-orbit` script

**Out of scope**
- Rebuilding or modifying the Orbit MCP server codebase
- Implementing full integration with GitHub, Notion, Asana, Linear, or Trello
- Setting up S3 backups or database configurations

**Source:** [GitHub - coollabsio/orbit: The only workspace you need. · GitHub](https://github.com/coollabsio/orbit)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
