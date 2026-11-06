---
type: spec
title: "Integrate Grok Bot Class onboarding content into NEXUS Prime"
created: 2026-11-05
source: "[[sources/2026-11-05-integrate-grok-bot-class-educational-content-into-nexus-prim]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-CORE-GATE]]", "[[NP-SHELL-CONVO]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Grok Bot Class onboarding content into NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Add a dedicated section in the NEXUS Prime onboarding flow to display Grok Bot Class educational content, including lessons and progress tracking.

**Acceptance criteria**
- [ ] A new route '/onboarding/grok' exists and renders a lesson list
- [ ] The file 'shell/src/features/onboarding/GrokLessonList.tsx' is created with a lesson list component
- [ ] A test 'shell/src/features/onboarding/GrokLessonList.test.tsx' confirms lesson rendering
- [ ] The 'nodes.yaml' includes a new node for the Grok Bot Class integration

**Evidence the PR must attach**
- Output of 'npm run check' confirming no registry errors
- URL '/onboarding/grok' with expected lesson list UI
- Test name 'GrokLessonList.test.tsx' with passing assertions

**Out of scope**
- Progress tracking backend implementation
- Email notification system for new lessons
- Legal disclaimer implementation

**Source:** [Grok Bot Class](https://grokbotclass.com/en)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
