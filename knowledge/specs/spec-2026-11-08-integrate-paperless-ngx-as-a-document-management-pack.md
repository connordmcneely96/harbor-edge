---
type: spec
title: "Integrate Paperless-ngx as a Document Management Pack"
created: 2026-11-08
source: "[[sources/2026-11-08-integrate-paperless-ngx-as-a-document-management-pack]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FACTORY-PACKS]]", "[[NP-RUNTIME-REGISTRY]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Paperless-ngx as a Document Management Pack** · builds in **harbor-edge** · effort M

Add Paperless-ngx as a document management pack to NEXUS Prime for scanning, indexing, and archiving documents.

**Acceptance criteria**
- [ ] A new file `docker/compose/paperless-ngx.yml` is created with a Docker Compose configuration for Paperless-ngx.
- [ ] The `install-paperless-ngx.sh` script is modified to include Paperless-ngx setup steps.
- [ ] The `README.md` includes a section on integrating Paperless-ngx with NEXUS Prime.
- [ ] A test script `test-paperless-integration.sh` is added to verify the integration.
- [ ] The `harbor.config.env` includes a `PAPERLESS_URL` environment variable.

**Evidence the PR must attach**
- Output of `cat docker/compose/paperless-ngx.yml`
- Output of `cat install-paperless-ngx.sh`
- Output of `cat README.md`
- Output of `cat test-paperless-integration.sh`
- Output of `grep PAPERLESS_URL harbor.config.env`

**Out of scope**
- Implementing full UI integration with NEXUS Prime
- Adding document search functionality to NEXUS Prime
- Implementing document access control

**Source:** [GitHub - paperless-ngx/paperless-ngx: A community-supported supercharged document manageme](https://github.com/paperless-ngx/paperless-ngx)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
