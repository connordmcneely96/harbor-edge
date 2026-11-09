---
type: spec
title: "Integrate Open WebUI as a UI Component for NEXUS Prime"
created: 2026-11-08
source: "[[sources/2026-11-08-integrate-open-webui-as-a-ui-component-for-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-SHELL-CONVO]]", "[[NP-SHELL-RAIL]]", "[[NP-SHELL-AGENTS]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Open WebUI as a UI Component for NEXUS Prime** · builds in **Nexus-Prime-AI-OS** · effort M

Add Open WebUI as a UI component to NEXUS Prime, supporting Ollama and OpenAI API. Ensure it is accessible through the shell and configured with environment variables.

**Acceptance criteria**
- [ ] A Dockerfile is added to the repo for Open WebUI with correct ports and volume mounts
- [ ] Environment variables for OLLAMA_BASE_URL and OPENAI_API_KEY are defined in the Docker run command
- [ ] Open WebUI is accessible at http://localhost:3000 after running the container
- [ ] The Docker image tag 'main' is used as specified in the source
- [ ] The 'docker run' command includes --add-host=host.docker.internal:host-gateway and -v open-webui:/app/backend/data
- [ ] A README.md entry is added documenting the integration steps

**Evidence the PR must attach**
- Output of 'docker ps' showing the running Open WebUI container
- Content of the Dockerfile used for Open WebUI
- Screenshot or URL response from http://localhost:3000
- Content of the README.md entry for Open WebUI integration

**Out of scope**
- Customizing Open WebUI's UI or features
- Adding additional models or integrations beyond Ollama and OpenAI API
- Setting up a production-grade deployment

**Source:** [GitHub - open-webui/open-webui: User-friendly AI Interface (Supports Ollama, OpenAI API, .](https://github.com/open-webui/open-webui)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
