---
type: spec
title: "Fetch and parse Grok Bot templates API"
created: 2026-11-04
source: "[[sources/2026-11-04-create-a-template-integration-module-for-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FACTORY-SPEC]]", "[[NP-FACTORY-BUILD]]", "[[NP-FACTORY-TEST]]", "[[NP-FACTORY-DEPLOY]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Fetch and parse Grok Bot templates API** · builds in **harbor-edge** · effort M

Create a script to fetch and parse Grok Bot's template data from the /feed.json endpoint for integration into NEXUS Prime.

**Acceptance criteria**
- [ ] A file named 'fetch-grokbot-templates.ts' is created in 'src/'
- [ ] The script logs the total number of templates fetched from the API
- [ ] The script outputs the first template's 'slug' and 'headline' to stdout
- [ ] The script includes a 'GET /_intake/grokbot' route that returns the parsed data

**Evidence the PR must attach**
- Output of 'node src/fetch-grokbot-templates.ts' showing template count
- Response from 'GET https://<APEX_DOMAIN>/_intake/grokbot' with at least one template's 'slug' and 'headline'

**Out of scope**
- Categorizing or customizing templates
- Deploying agent workflows
- Integrating with NEXUS Prime's registry or software factory

**Source:** [https://grokbot.dev/api/v1/feed.json](https://grokbot.dev/api/v1/feed.json)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
