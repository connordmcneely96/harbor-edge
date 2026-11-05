---
type: spec
title: "Fetch and register Grok Bot templates in NEXUS Prime"
created: 2026-11-04
source: "[[sources/2026-11-04-create-a-template-integration-module-for-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FACTORY-SPEC]]", "[[NP-FACTORY-BUILD]]", "[[NP-FACTORY-TEST]]", "[[NP-FACTORY-DEPLOY]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Fetch and register Grok Bot templates in NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Create a module to fetch Grok Bot templates from the API and register them in the NEXUS Prime registry. Focus on fetching and parsing data.

**Acceptance criteria**
- [ ] A file 'src/grokbot/fetch-templates.ts' exists with a function to fetch templates from 'https://grokbot.dev/api/v1/feed.json'
- [ ] The function logs the count of fetched templates to the console
- [ ] A node 'NP-GROK-TEMPLATE-REGISTRY' is added to 'architecture/nodes.yaml' with type 'registry'
- [ ] The 'npm run check' command passes without errors
- [ ] The 'npm run map' command generates 'docs/02-architecture/system-map.md' with the new node

**Evidence the PR must attach**
- Output of 'npm run check' showing no errors
- Output of 'npm run map' showing the new node in the system map
- Console log from 'src/grokbot/fetch-templates.ts' showing template count

**Out of scope**
- Categorizing templates
- Customizing templates
- Deploying templates as workflows

**Source:** [https://grokbot.dev/api/v1/feed.json](https://grokbot.dev/api/v1/feed.json)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
