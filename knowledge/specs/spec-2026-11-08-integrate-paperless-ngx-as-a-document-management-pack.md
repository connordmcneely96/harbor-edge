---
type: spec
title: "Integrate Paperless-ngx as a Document Management Pack"
created: 2026-11-08
source: "[[sources/2026-11-08-integrate-paperless-ngx-as-a-document-management-pack]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FACTORY-PACKS]]", "[[NP-RUNTIME-REGISTRY]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Paperless-ngx as a Document Management Pack** · builds in **Nexus-Prime-AI-OS** · effort M

Add Paperless-ngx as a document management pack within NEXUS Prime, using Docker Compose for deployment and ensuring basic functionality is accessible.

**Acceptance criteria**
- [ ] A new node for Paperless-ngx is added to architecture/nodes.yaml
- [ ] The file docker-compose-paperless-ngx.yml is created in the /docker/compose directory
- [ ] The install-paperless-ngx.sh script is referenced in the NEXUS Prime documentation
- [ ] A placeholder UI element for Paperless-ngx is added to the NEXUS Prime interface

**Evidence the PR must attach**
- Output of `npm run check` confirming valid node registration
- URL to the Paperless-ngx documentation page in NEXUS Prime
- Output of `grep 'paperless' architecture/nodes.yaml` showing the new node

**Out of scope**
- Full UI integration with Paperless-ngx
- Document logging to the run ledger
- Security hardening or local deployment setup

**Source:** [GitHub - paperless-ngx/paperless-ngx: A community-supported supercharged document manageme](https://github.com/paperless-ngx/paperless-ngx)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
