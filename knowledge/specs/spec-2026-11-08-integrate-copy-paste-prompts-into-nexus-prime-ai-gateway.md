---
type: spec
title: "Integrate ScrollLaunch Prompt URLs into NEXUS Prime Intake"
created: 2026-11-08
source: "[[sources/2026-11-08-integrate-copy-paste-prompts-into-nexus-prime-ai-gateway]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-MESH-GATEWAY]]", "[[NP-GROK-TEMPLATES]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate ScrollLaunch Prompt URLs into NEXUS Prime Intake** · builds in **harbor-edge** · effort S

Add ScrollLaunch prompt URLs to the intake system so agents can fetch and apply prompts directly from the web. Supports AI visibility and SEO optimization tasks.

**Acceptance criteria**
- [ ] A new file 'src/scrolllaunch-prompts.ts' is created with ScrollLaunch prompt URLs
- [ ] The '/_intake/scrape' route handles URL scraping and logs results in 'knowledge/scrolllaunch.md'
- [ ] A test file 'tests/scrolllaunch-test.ts' verifies prompt URL fetching and parsing
- [ ] The 'harbor.config.env' includes a 'SCROLLLAUNCH_PROMPT_URLS' list of 3 example URLs

**Evidence the PR must attach**
- Output of 'node src/scrolllaunch-prompts.ts --list'
- Response from 'GET /_intake/scrape?url=https://scrolllaunch.com/prompts'
- Test results from 'npm run test --scrolllaunch'

**Out of scope**
- Implementing prompt logic in agents
- Creating new AI workflows for prompts
- Adding new UI components for prompts

**Source:** [Copy-Paste Prompts for Claude Code & Cursor \| ScrollLaunch](https://scrolllaunch.com/prompts)

🟢 Spec gate: pass (spec-gate-v2)
