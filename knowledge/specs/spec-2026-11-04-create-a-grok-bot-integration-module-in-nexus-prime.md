---
type: spec
title: "Create Grok Bot registry node in NEXUS Prime"
created: 2026-11-04
source: "[[sources/2026-11-04-create-a-grok-bot-integration-module-in-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Create Grok Bot registry node in NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort S

Add a registry node for Grok Bot assets to the NEXUS Prime system map, enabling future integration with the tool fabric.

**Acceptance criteria**
- [ ] File 'architecture/nodes.yaml' contains a new node NP-GROK-BOT-REGISTRY
- [ ] Node NP-GROK-BOT-REGISTRY has a 'type' of 'registry'
- [ ] Node NP-GROK-BOT-REGISTRY has a 'source' pointing to 'grokbot.dev'
- [ ] Command 'npm run check' passes without errors

**Evidence the PR must attach**
- Output of 'grep NP-GROK-BOT-REGISTRY architecture/nodes.yaml'
- Output of 'npm run check'

**Out of scope**
- Plugin testing
- Workflow execution
- Performance validation

**Source:** [grokbot.dev — ready-to-use Grok Bot prompts, plugins & collections](https://grokbot.dev)

🟢 Spec gate: pass (spec-gate-v1)
