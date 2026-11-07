---
type: spec
title: "Integrate NVIDIA-NeMo/Switchyard for model routing"
created: 2026-11-07
source: "[[sources/2026-11-05-integrate-nvidia-nemo-tools-into-nexus-prime-for-model-routi]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate NVIDIA-NeMo/Switchyard for model routing** · builds in **Nexus-Prime-AI-OS** · effort M

Add Switchyard as a model routing capability with API compatibility. Verify integration via CLI command and config file.

**Acceptance criteria**
- [ ] File 'src/routing/switchyard.ts' exists with a basic routing interface
- [ ] Route '/api/model/route' returns 200 with 'switchyard' in the response body
- [ ] Command 'npm run switchyard:status' outputs 'Switchyard initialized'
- [ ] Config file 'config/model-routing.yaml' includes 'provider: switchyard'

**Evidence the PR must attach**
- Output of 'npm run switchyard:status'
- Response from 'curl http://localhost:3000/api/model/route'
- File 'config/model-routing.yaml'

**Out of scope**
- Nemotron training integration
- NeMo Anonymizer for data protection
- labs-molt and NeMo Gym for RL

**Source:** [NVIDIA-NeMo · GitHub](https://github.com/NVIDIA-NeMo)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
