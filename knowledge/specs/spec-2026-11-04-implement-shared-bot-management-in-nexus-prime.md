---
type: spec
title: "Add HTTP method validation to API endpoints"
created: 2026-11-04
source: "[[sources/2026-11-04-implement-shared-bot-management-in-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-CORE-ORCH]]", "[[NP-CORE-GATE]]", "[[NP-SHELL-AGENTS]]", "[[NP-SHELL-CONVO]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Add HTTP method validation to API endpoints** · builds in **harbor-edge** · effort S

Ensure API endpoints return a 405 Method Not Allowed error for invalid HTTP methods. Validate against known allowed methods for each endpoint.

**Acceptance criteria**
- [ ] A file named 'http-method-validation.ts' is added to the 'src' directory
- [ ] The endpoint '/api/bots' returns 405 when POST is used
- [ ] The endpoint '/api/bots' returns 200 when GET is used
- [ ] The endpoint '/api/bots/:id' returns 405 when DELETE is used
- [ ] The endpoint '/api/bots/:id' returns 200 when GET is used

**Evidence the PR must attach**
- Output of 'curl -I https://<APEX_DOMAIN>/api/bots' showing 405 status when POST is used
- Output of 'curl -I https://<APEX_DOMAIN>/api/bots' showing 200 status when GET is used
- Output of 'curl -I https://<APEX_DOMAIN>/api/bots/123' showing 405 status when DELETE is used
- Output of 'curl -I https://<APEX_DOMAIN>/api/bots/123' showing 200 status when GET is used

**Out of scope**
- Implementing access controls for shared bots
- Creating a template integration module for NEXUS Prime
- Creating a script to fetch and process Grok Bot API status
- Creating a Grok Bot integration module in NEXUS Prime
- Integrating Grok Bot Guides into NEXUS Prime

**Source:** [Shared Bots \| SpaceXSI Docs](https://docs.x.ai/grok-bot/team-bots)

🟢 Spec gate: pass (spec-gate-v1)
