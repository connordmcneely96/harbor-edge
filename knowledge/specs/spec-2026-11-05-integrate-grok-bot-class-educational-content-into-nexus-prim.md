---
type: spec
title: "Integrate Grok Bot Class onboarding content into NEXUS Prime"
created: 2026-11-05
source: "[[sources/2026-11-05-integrate-grok-bot-class-educational-content-into-nexus-prim]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-CORE-GATE]]", "[[NP-SHELL-CONVO]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Grok Bot Class onboarding content into NEXUS Prime** · builds in **harbor-edge** · effort M

Add a dedicated section in NEXUS Prime's onboarding flow to display Grok Bot Class lessons, allowing users to access and track progress through educational content.

**Acceptance criteria**
- [ ] A new route '/onboarding/grok' exists and returns a 200 status
- [ ] The '/onboarding/grok' route renders a page with Grok Bot Class lesson links
- [ ] The page includes a 'Progress Tracker' section with a checkbox for each lesson
- [ ] The page includes a 'Get Started' button that redirects to Grok Bot Class website

**Evidence the PR must attach**
- Output of `curl -I https://<APEX_DOMAIN>/onboarding/grok`
- Screenshot of the '/onboarding/grok' page showing lesson links and progress tracker
- Output of `grep '/onboarding/grok' src/worker.ts`

**Out of scope**
- Integrating actual lesson content from Grok Bot Class
- Tracking user progress across sessions
- Connecting to Grok Bot Class API for lesson status

**Source:** [Grok Bot Class](https://grokbotclass.com/en)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
