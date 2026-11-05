---
type: spec
title: "Integrate EveryApp CLI into NEXUS Prime"
created: 2026-11-04
source: "[[sources/2026-11-04-create-a-nexus-prime-integration-for-everyapp-framework]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]", "[[NP-OPS-REVENUE]]", "[[NP-RUNTIME-REGISTRY]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate EveryApp CLI into NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Add the EveryApp CLI as a first-class tool in NEXUS Prime, allowing developers to run 'everyapp' commands directly from the platform.

**Acceptance criteria**
- [ ] A new file 'scripts/everyapp-cli.js' exists with a basic CLI wrapper
- [ ] Running 'npm run everyapp -- --version' outputs the EveryApp CLI version
- [ ] The CLI is listed in 'docs/01-sources/artifacts/everyapp-readme.md' as a supported tool
- [ ] The 'everyapp' command is available in the shell/ directory

**Evidence the PR must attach**
- Output of 'npm run everyapp -- --version'
- File 'scripts/everyapp-cli.js' content
- URL: https://nexus-prime.example.com/docs/01-sources/artifacts/everyapp-readme.md

**Out of scope**
- Full integration with EveryApp's deployment pipeline
- Security mechanism implementation
- Standardized architecture patterns

**Source:** [GitHub - every-app/every-app: Make every SaaS open source. · GitHub](https://github.com/every-app/every-app)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
