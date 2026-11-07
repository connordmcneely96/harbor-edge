---
type: spec
title: "Integrate Nemotron 3.5 Lightning into NEXUS Prime for model routing"
created: 2026-11-07
source: "[[sources/2026-11-05-integrate-nvidia-nemo-tools-into-nexus-prime-for-model-routi]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Nemotron 3.5 Lightning into NEXUS Prime for model routing** · builds in **harbor-edge** · effort M

Add Nemotron 3.5 Lightning as a routing candidate in NEXUS Prime. Implement a routing note to differentiate it from router-v3. No training or GPU work involved.

**Acceptance criteria**
- [ ] File `src/nemo-nemotron-routing.ts` is added with routing logic for Nemotron 3.5 Lightning
- [ ] Route `/_intake/model-routing/nemotron` is implemented and returns 200 status code
- [ ] File `src/routing-notes.ts` is updated with a note comparing Nemotron 3.5 Lightning to router-v3
- [ ] File `setup.sh` includes the new routing file in the Harbor container
- [ ] File `harbor.config.env` includes a placeholder `NEMOTRON_API_KEY`

**Evidence the PR must attach**
- Output of `grep 'NEMOTRON_API_KEY' harbor.config.env`
- Output of `curl -I https://<APEX_DOMAIN>/_intake/model-routing/nemotron`
- Content of `src/routing-notes.ts`

**Out of scope**
- No training or GPU work
- No integration with Switchyard or other NeMo projects

**Source:** [NVIDIA-NeMo · GitHub](https://github.com/NVIDIA-NeMo)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
