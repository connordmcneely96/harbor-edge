---
type: spec
title: "Integrate pi-google-services MCP Server"
created: 2026-11-05
source: "[[sources/2026-11-05-integrate-pi-google-services-mcp-server-for-google-services]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate pi-google-services MCP Server** · builds in **Nexus-Prime-AI-OS** · effort M

Add pi-google-services as a node to enable Google services management via MCP server in NEXUS Prime.

**Acceptance criteria**
- [ ] File 'architecture/nodes.yaml' includes 'NP-GOOGLE-SERVICES-MCP' with type 'mcp-server'
- [ ] Command 'pi install pi-google-services' is available in the shell
- [ ] Command 'pi-google-services setup' is available in the shell
- [ ] File 'docs/02-architecture/system-map.md' includes 'NP-GOOGLE-SERVICES-MCP' in the system map

**Evidence the PR must attach**
- Output of 'npm run map' showing 'NP-GOOGLE-SERVICES-MCP' in system map
- Output of 'pi --help' showing 'pi-google-services setup' command

**Out of scope**
- OAuth2 PKCE implementation
- Attachments feature for emails
- 36 tools integration
- CLI features beyond setup

**Source:** [pi-google-services · Packages · Pi](https://pi.dev/packages/pi-google-services)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
