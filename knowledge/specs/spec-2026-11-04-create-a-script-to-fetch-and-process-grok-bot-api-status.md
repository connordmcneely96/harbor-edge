---
type: spec
title: "Fetch and process Grok Bot API status"
created: 2026-11-04
source: "[[sources/2026-11-04-create-a-script-to-fetch-and-process-grok-bot-api-status]]"
session: "[[S6]]"
nodes: ["[[NP-OBS-HEALTH]]", "[[NP-FABRIC-REGISTRY]]", "[[NP-CORE-GATE]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Fetch and process Grok Bot API status** · builds in **harbor-edge** · effort M

Create a script to fetch and parse Grok Bot API status data, and log key details for integration with NEXUS Prime.

**Acceptance criteria**
- [ ] A file named 'fetch-grok-status.ts' exists in 'src/'
- [ ] The script logs 'Grok Bot API version: X.Y.Z' when run
- [ ] The script outputs 'Stability: stable' or 'unstable' based on API response
- [ ] The script logs 'New features: [list]' if any are present in the API response

**Evidence the PR must attach**
- Output of 'node src/fetch-grok-status.ts' showing version and stability
- File 'src/fetch-grok-status.ts' with correct logic to parse 'status.json'

**Out of scope**
- Integration with NEXUS Prime beyond logging
- Handling of 'next' cursors or pagination
- Display of 'notices' or 'templates' fields

**Source:** [https://grokbot.dev/api/v1/status.json](https://grokbot.dev/api/v1/status.json)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
