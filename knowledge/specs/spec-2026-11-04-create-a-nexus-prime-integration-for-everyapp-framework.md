---
type: spec
title: "Integrate EveryApp CLI into NEXUS Prime"
created: 2026-11-04
source: "[[sources/2026-11-04-create-a-nexus-prime-integration-for-everyapp-framework]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]", "[[NP-OPS-REVENUE]]", "[[NP-RUNTIME-REGISTRY]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate EveryApp CLI into NEXUS Prime** · builds in **harbor-edge** · effort M

Add the EveryApp CLI as a tool within NEXUS Prime's developer environment to streamline app deployment and management.

**Acceptance criteria**
- [ ] File 'src/agent.ts' includes a new command 'everyapp' that executes the CLI
- [ ] Command 'everyapp --version' outputs the CLI version from the package.json
- [ ] The CLI is available in the same environment as other developer tools
- [ ] No new secrets or environment variables are committed to the repo

**Evidence the PR must attach**
- Output of 'npm run typecheck' showing no errors
- Output of 'everyapp --version' from a GitHub Actions workflow
- A PR comment with the command 'everyapp --version' and its output

**Out of scope**
- Implementing EveryApp's full framework
- Security integration with EveryApp
- Standardized architecture patterns

**Source:** [GitHub - every-app/every-app: Make every SaaS open source. · GitHub](https://github.com/every-app/every-app)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
