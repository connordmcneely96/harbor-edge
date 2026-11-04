---
type: spec
title: "Integrate Scrapling for web scraping in NEXUS Prime"
created: 2026-11-04
source: "[[sources/2026-11-04-integrate-scrapling-as-a-data-extraction-tool-for-nexus-prim]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-MCP-IN]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Scrapling for web scraping in NEXUS Prime** · builds in **harbor-edge** · effort M

Add initial Scrapling integration to enable web scraping via the MCP server, focusing on setup and basic configuration.

**Acceptance criteria**
- [ ] File 'src/craft-anything.ts' is updated with a new 'scrape' command handler
- [ ] Command 'scrape <url>' is added to 'src/craft-anything.ts' with a placeholder implementation
- [ ] A new 'scrapling' directory is created in 'src/' with a 'config.ts' file
- [ ] A 'scrapling' dependency is added to 'package.json' with version pinned
- [ ] A new route '/_intake/scrape' is added to 'src/intake.ts' with a 200 status code
- [ ] A new test 'test/scrapling.test.ts' is created with a passing test for the scrape command

**Evidence the PR must attach**
- Output of 'git diff' showing changes to 'src/craft-anything.ts'
- Output of 'git diff' showing changes to 'package.json'
- Output of 'git diff' showing changes to 'src/intake.ts'
- Output of 'git diff' showing changes to 'test/scrapling.test.ts'

**Out of scope**
- Implementing full Scrapling API integration
- Handling anti-bot measures like Cloudflare
- Data export functionality (JSON/CSV/XML)
- AI integration with Scrapling

**Source:** [Scrapling: Python Web Scraping Framework](https://scrapling.readthedocs.io/en/latest/index.html)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
