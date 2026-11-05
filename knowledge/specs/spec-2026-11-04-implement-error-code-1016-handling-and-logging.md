---
type: spec
title: "Handle error code 1016 with logging"
created: 2026-11-04
source: "[[sources/2026-11-04-implement-error-code-1016-handling-and-logging]]"
session: "[[S6]]"
nodes: ["[[NP-GOV-TRUST]]", "[[NP-GOV-ABUSE]]", "[[NP-GOV-REGULATED]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Handle error code 1016 with logging** · builds in **harbor-edge** · effort M

Implement logging for error code 1016 to indicate corrupted or placeholder files, with clear messages and integration into observability.

**Acceptance criteria**
- [ ] File 'src/intake.ts' has a new function 'handleErrorCode1016' that logs 'Error 1016: File is a placeholder or corrupted.'
- [ ] A new log entry 'Error 1016: File is a placeholder or corrupted.' appears in the GitHub Actions workflow output when the error is triggered.
- [ ] The log entry includes the file path from the source URL (e.g., 'https://2026-11-04-1700-destiny-trailer.md').

**Evidence the PR must attach**
- Output from GitHub Actions workflow showing 'Error 1016: File is a placeholder or corrupted.' with file path.
- Commit diff showing the new function 'handleErrorCode1016' in 'src/intake.ts'.

**Out of scope**
- Integration with NP-GOV-TRUST, NP-GOV-ABUSE, or NP-GOV-REGULATED nodes
- Automated resolution of error 1016
- Version control or backup systems

**Source:** [https://2026-11-04-1700-destiny-trailer.md](https://2026-11-04-1700-destiny-trailer.md)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
