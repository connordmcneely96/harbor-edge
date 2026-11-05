---
type: spec
title: "Parse and Apply Grok Bot Guide Templates"
created: 2026-11-04
source: "[[sources/2026-11-04-integrate-grok-bot-guides-into-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-CORE-GATE]]", "[[NP-FACTORY-DOD]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Parse and Apply Grok Bot Guide Templates** · builds in **Nexus-Prime-AI-OS** · effort M

Integrate Grok Bot Guide templates into NEXUS Prime to enable agents to follow playbooks for different functions.

**Acceptance criteria**
- [ ] A new file 'grob-gui-templates.ts' is created with parsed Grok Bot Guide data.
- [ ] A route '/api/grok-templates' returns a JSON list of Grok Bot Guide templates.
- [ ] The command 'npm run verify:bundle' passes without errors.
- [ ] The file 'architecture/nodes.yaml' includes a new node NP-GROK-TEMPLATES.

**Evidence the PR must attach**
- Output of 'npm run verify:bundle' showing no errors.
- Response from '/api/grok-templates' with at least 5 Grok Bot Guide templates.

**Data contract**
```ts
interface GrokTemplate { id: string; slug: string; headline: string; summary: string; categories: string[]; share_url?: string; }
```

**Out of scope**
- Integration with Linear, Slack, or Notion
- Shared bot management or user access controls
- Full playbook execution or agent reasoning trails

**Source:** [Grok Bot Guides](https://x.ai/bot/guides)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
