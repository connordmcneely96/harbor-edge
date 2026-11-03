---
type: spec
title: "Add AI Template Library Access Endpoint"
created: 2026-11-02
source: "[[sources/2026-11-02-create-a-template-based-system-for-nexus-prime-using-ai-temp]]"
session: ""
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]", "[[NP-FACTORY-PACKS]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Add AI Template Library Access Endpoint** · builds in **harbor-edge** · effort M

Implement a basic endpoint for accessing AI template library metadata, enabling users to list available templates. This is the first step in building a template-based system for NEXUS Prime.

**Acceptance criteria**
- [ ] File: src/worker.ts must have a new route '/_templates' handling GET requests
- [ ] Command: curl -X GET https://<APEX_DOMAIN>/_templates must return a 200 status code
- [ ] Output: The response must include a JSON object with 'templates' array containing at least one sample template name
- [ ] UI Element: No UI changes required, but the endpoint must be documented in knowledge/context.md

**Evidence the PR must attach**
- curl -X GET https://<APEX_DOMAIN>/_templates output
- Commit hash of src/worker.ts change
- Commit hash of knowledge/context.md change

**Out of scope**
- Template customization functionality
- Integration with NEXUS Prime workflows
- Project management features

**Source:** [Kimi Inspiration \| Remix-ready AI templates](https://www.kimi.ai/inspiration)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
