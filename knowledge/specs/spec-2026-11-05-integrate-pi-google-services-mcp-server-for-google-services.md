---
type: spec
title: "Integrate pi-google-services MCP Server for Google Services Management"
created: 2026-11-05
source: "[[sources/2026-11-05-integrate-pi-google-services-mcp-server-for-google-services]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate pi-google-services MCP Server for Google Services Management** · builds in **harbor-edge** · effort M

Add the pi-google-services MCP server to NEXUS Prime for managing Google services via an AI agent with OAuth2 PKCE flow.

**Acceptance criteria**
- [ ] A new file 'src/mcp/pi-google-services.ts' exists with the MCP server setup code
- [ ] The 'pi-google-services setup' command is available and runs without error
- [ ] The OAuth2 PKCE flow is implemented in 'src/auth/google-oauth.ts'
- [ ] The 'pi install' command is recognized and logs a success message
- [ ] A test file 'tests/mcp/pi-google-services.test.ts' exists with a passing test

**Evidence the PR must attach**
- Output of 'npm run test' showing the new test passes
- URL: https://<APEX_DOMAIN>/_intake/pause?key=... (HARBOR_INTERNAL_KEY) to verify server status
- File 'src/mcp/pi-google-services.ts' content
- File 'tests/mcp/pi-google-services.test.ts' content

**Out of scope**
- Full integration with Pi's agent system
- Implementation of all 36 tools
- Customization of OAuth client with user credentials.json

**Source:** [pi-google-services · Packages · Pi](https://pi.dev/packages/pi-google-services)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
