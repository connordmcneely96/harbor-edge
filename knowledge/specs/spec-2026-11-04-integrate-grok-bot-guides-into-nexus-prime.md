---
type: spec
title: "Integrate Grok Bot Guide Templates into NEXUS Prime"
created: 2026-11-04
source: "[[sources/2026-11-04-integrate-grok-bot-guides-into-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-CORE-GATE]]", "[[NP-FACTORY-DOD]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Grok Bot Guide Templates into NEXUS Prime** · builds in **harbor-edge** · effort M

Add support to parse and apply Grok Bot Guide templates within NEXUS Prime, enabling agents to follow playbooks for different functions.

**Acceptance criteria**
- [ ] A new file 'src/grok-bot-templates.ts' is created with parsed Grok Bot Guide templates
- [ ] A route '/_intake/grok-templates' returns a JSON list of template slugs and summaries
- [ ] The file 'sprints/sprint-01-mvp.md' includes a test case for template parsing
- [ ] The command 'npm run check-embeds' passes without errors

**Evidence the PR must attach**
- Output of 'cat src/grok-bot-templates.ts' showing template data structure
- Response from 'curl https://<APEX_DOMAIN>/_intake/grok-templates' with template list
- Test name 'test-grok-templates-parsed' in 'npm test' output
- Output of 'npm run check-embeds' showing no embed errors

**Out of scope**
- Full integration with Linear, Slack, and Notion
- Creating reusable bot configuration templates
- Implementing Grok Bot agent automation

**Source:** [Grok Bot Guides](https://x.ai/bot/guides)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
