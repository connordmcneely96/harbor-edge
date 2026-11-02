---
type: spec
title: "Integrate Hume Audio Decisions API for coding agents"
created: 2026-11-02
source: "[[sources/2026-11-02-implement-hume-audio-decisions-api-integration-for-coding-ag]]"
session: "[[S6]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Hume Audio Decisions API for coding agents** · builds in **harbor-edge** · effort M

Add Hume Audio Decisions API integration to allow coding agents to process audio and answer structured questions. Includes skill setup, MCP connection, and request formatting.

**Acceptance criteria**
- [ ] File `src/agent.ts` includes Hume API skill setup code
- [ ] Endpoint `/audio-decisions` routes to Hume API with multipart/form-data
- [ ] Test file `test/agent.test.ts` confirms API request structure
- [ ] Documentation added to `/llms.txt/hume` with API usage examples

**Evidence the PR must attach**
- Output of `npm run typecheck` showing no errors in `src/agent.ts`
- Response from `curl -X POST https://<APEX_DOMAIN>/audio-decisions -F 'questions={"type":"choice","options":["A","B"]}' -F 'audio=@test.wav'`
- Markdown file `knowledge/llms/hume.md` with API request examples

**Out of scope**
- Full audio processing pipeline
- Real-time audio streaming integration
- Hume API authentication secrets

**Source:** [For coding agents \| Hume API](https://dev.hume.ai/audio-decisions/docs/for-coding-agents)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
