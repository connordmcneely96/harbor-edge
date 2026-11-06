---
type: spec
title: "Integrate NVIDIA-NeMo Switchyard for model routing in NEXUS Prime"
created: 2026-11-05
source: "[[sources/2026-11-05-integrate-nvidia-nemo-tools-into-nexus-prime-for-model-routi]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate NVIDIA-NeMo Switchyard for model routing in NEXUS Prime** · builds in **harbor-edge** · effort M

Add Switchyard integration to route LLM traffic with API compatibility, enabling flexible model selection in NEXUS Prime workflows.

**Acceptance criteria**
- [ ] A new file `src/nemo-switchyard.ts` is added with Switchyard API routing logic
- [ ] The route `/_intake/model-routing` is implemented and returns a 200 status code
- [ ] A test file `tests/nemo-switchyard.test.ts` is created with a mock response
- [ ] The `setup.sh` script includes the new file in the Harbor container
- [ ] The `harbor.config.env` file includes a `NEMO_SWITCHYARD_API_KEY` placeholder
- [ ] The `deploy.yml` workflow includes a `test-nemo-switchyard` job

**Evidence the PR must attach**
- Output of `npm run typecheck` showing no errors
- Test output from `npm test` confirming `nemo-switchyard.test.ts` passes
- Response from `curl -X GET https://<APEX_DOMAIN>/_intake/model-routing`
- Commit message including `src/nemo-switchyard.ts` in `setup.sh`

**Out of scope**
- Nemotron Developer Asset Hub integration
- NeMo Anonymizer implementation
- Labs-molt or NeMo Gym integration

**Source:** [NVIDIA-NeMo · GitHub](https://github.com/NVIDIA-NeMo)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
