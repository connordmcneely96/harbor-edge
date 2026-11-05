---
type: spec
title: "Add HTTP method validation to API endpoints"
created: 2026-11-04
source: "[[sources/2026-11-04-add-http-method-validation-to-api-endpoints]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-MCP-IN]]", "[[NP-MESH-GATEWAY]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Add HTTP method validation to API endpoints** · builds in **harbor-edge** · effort M

Implement a validation layer to check HTTP methods against expected endpoints, ensuring invalid requests are rejected with clear error messages.

**Acceptance criteria**
- [ ] A new file 'src/method-validator.ts' is created with a validateMethod function
- [ ] The endpoint '/api/test' returns 405 Method Not Allowed when using POST
- [ ] The endpoint '/api/test' returns 200 OK when using GET
- [ ] The error message 'Method not allowed' is returned for invalid HTTP methods

**Evidence the PR must attach**
- Output of 'curl -I https://<APEX_DOMAIN>/api/test' with POST method
- Output of 'curl -I https://<APEX_DOMAIN>/api/test' with GET method
- Content of 'src/method-validator.ts'

**Out of scope**
- Implementing full API routing logic
- Adding new endpoints
- Updating existing middleware

**Source:** [https://mcp.grokbot.dev/mcp](https://mcp.grokbot.dev/mcp)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
