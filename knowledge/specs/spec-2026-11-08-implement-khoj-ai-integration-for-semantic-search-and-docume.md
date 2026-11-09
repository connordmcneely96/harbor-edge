---
type: spec
title: "Integrate Khoj AI for semantic search and document processing"
created: 2026-11-08
source: "[[sources/2026-11-08-implement-khoj-ai-integration-for-semantic-search-and-docume]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-GRAPH-REGISTRY]]", "[[NP-GRAPH-EVIDENCE]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Khoj AI for semantic search and document processing** · builds in **harbor-edge** · effort M

Add Khoj AI as a semantic search and document processing tool to enhance NEXUS Prime's research capabilities. Integrate it as a dependency and expose its API endpoints.

**Acceptance criteria**
- [ ] File 'khoj-integration.ts' is added to 'src/' with Khoj API initialization code.
- [ ] Route '/_intake/khoj' is added to 'src/intake.ts' with correct internal key validation.
- [ ] Command 'npm install khoj' is added to 'setup.sh' to install Khoj as a dependency.
- [ ] File 'khoj.config.env' is created with Khoj API endpoint and auth configuration.
- [ ] Endpoint '/_intake/khoj' returns a 200 status code and JSON response with 'status': 'ok'.

**Evidence the PR must attach**
- Output of 'npm install khoj' in the PR's CI logs.
- URL 'https://<APEX_DOMAIN>/_intake/khoj' with expected response: {"status": "ok"}.
- File 'src/khoj-integration.ts' with Khoj API setup code.

**Out of scope**
- Implementing custom agents or advanced LLM integrations with Khoj.
- Building UI components for Khoj within the web app.

**Source:** [GitHub - khoj-ai/khoj: Your AI second brain. Self-hostable. Get answers from the web or yo](https://github.com/khoj-ai/khoj)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
