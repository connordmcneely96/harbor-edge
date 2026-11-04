---
type: spec
title: "Integrate Scrapling with MCP for Data Extraction"
created: 2026-11-04
source: "[[sources/2026-11-04-integrate-scrapling-as-a-data-extraction-tool-for-nexus-prim]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-MCP-IN]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Scrapling with MCP for Data Extraction** · builds in **Nexus-Prime-AI-OS** · effort M

Add basic integration of Scrapling to work with the MCP server for data extraction, focusing on setup and initial configuration.

**Acceptance criteria**
- [ ] A new file 'scrapling-mcp-adapter.ts' is created in the adapters directory.
- [ ] The 'scrapling-mcp-adapter.ts' imports and uses the MCP client from 'np-fabric-mcp-in'.
- [ ] A command 'npm run test:scrapling' runs without errors and outputs 'Scrapling integration test passed'.
- [ ] The 'nodes.yaml' includes a new node 'NP-FABRIC-SCRAPLING' with type 'data-extractor'.

**Evidence the PR must attach**
- Output of 'npm run test:scrapling' showing 'Scrapling integration test passed'.
- URL to the 'scrapling-mcp-adapter.ts' file in the PR.
- Commit diff showing 'NP-FABRIC-SCRAPLING' added to 'nodes.yaml'.

**Data contract**
```ts
interface ScraplingConfig { url: string; format: 'json' | 'csv' | 'xml'; }
```

**Out of scope**
- Implementing browser automation for anti-bot measures
- Full AI integration with Scrapling
- Data export functionality beyond basic configuration

**Source:** [Scrapling: Python Web Scraping Framework](https://scrapling.readthedocs.io/en/latest/index.html)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
