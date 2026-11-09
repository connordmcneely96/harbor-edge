---
type: spec
title: "Integrate Open WebUI as a UI Component for NEXUS Prime"
created: 2026-11-08
source: "[[sources/2026-11-08-integrate-open-webui-as-a-ui-component-for-nexus-prime]]"
session: "[[S6]]"
nodes: ["[[NP-SHELL-CONVO]]", "[[NP-SHELL-RAIL]]", "[[NP-SHELL-AGENTS]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v2: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Integrate Open WebUI as a UI Component for NEXUS Prime** · builds in **harbor-edge** · effort M

Add Open WebUI as a UI component to NEXUS Prime for managing AI models and agent interactions via Ollama and OpenAI API.

**Acceptance criteria**
- [ ] A new file `src/open-webui.ts` is added with a basic integration script.
- [ ] The Docker image `ghcr.io/open-webui/open-webui:main` is referenced in `setup.sh`.
- [ ] Environment variables for OLLAMA_BASE_URL and OPENAI_API_KEY are documented in `harbor.config.env`.
- [ ] A new route `/open-webui` is added to `src/worker.ts` to serve Open WebUI.
- [ ] The `setup.sh` script includes the new `src/open-webui.ts` file in the container.

**Evidence the PR must attach**
- Output of `git diff setup.sh` showing the new file inclusion.
- Output of `git diff src/worker.ts` showing the new route addition.
- Output of `git diff harbor.config.env` showing new environment variables.

**Out of scope**
- Customizing Open WebUI's UI or features beyond basic integration.
- Adding new dependencies not already in the repo.
- Implementing advanced model management features.

**Source:** [GitHub - open-webui/open-webui: User-friendly AI Interface (Supports Ollama, OpenAI API, .](https://github.com/open-webui/open-webui)

🟡 Spec gate: pass with notes (spec-gate-v2)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
