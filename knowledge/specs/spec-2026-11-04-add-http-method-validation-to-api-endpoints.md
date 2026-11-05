---
type: spec
title: "Add HTTP method validation to API endpoints"
created: 2026-11-04
source: "[[sources/2026-11-04-add-http-method-validation-to-api-endpoints]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-MCP-IN]]", "[[NP-MESH-GATEWAY]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Add HTTP method validation to API endpoints** · builds in **Nexus-Prime-AI-OS** · effort M

Implement a validation layer to ensure HTTP methods match expected endpoints, improving error handling and system reliability.

**Acceptance criteria**
- [ ] File 'src/middleware/method-validator.ts' exists and exports a validation function
- [ ] Endpoint '/api/templates' returns 405 Method Not Allowed for invalid HTTP methods
- [ ] Error response for invalid method includes 'Invalid HTTP method' in the body
- [ ] Validation middleware is registered in 'src/server.ts'

**Evidence the PR must attach**
- Output of 'curl -I http://localhost:3000/api/templates' with POST method
- Output of 'curl -I http://localhost:3000/api/templates' with GET method
- Test name: 'should reject invalid HTTP methods for /api/templates'

**Out of scope**
- Implementing rate limiting or authentication
- Adding new endpoints or modifying existing ones
- Changing the structure of the response body beyond method validation

**Source:** [https://mcp.grokbot.dev/mcp](https://mcp.grokbot.dev/mcp)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
