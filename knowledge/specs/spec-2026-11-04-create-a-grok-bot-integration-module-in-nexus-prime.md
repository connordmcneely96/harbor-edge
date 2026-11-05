---
type: spec
title: "Add Grok Bot Template Registry Endpoint"
created: 2026-11-04
source: "[[sources/2026-11-04-create-a-grok-bot-integration-module-in-nexus-prime]]"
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

📝 **Spec draft — Add Grok Bot Template Registry Endpoint** · builds in **harbor-edge** · effort M

Expose an API endpoint to fetch Grok Bot templates for integration with NEXUS Prime. Includes a registry of available templates and metadata.

**Acceptance criteria**
- [ ] A new route `/api/grokbot/templates` exists in `src/worker.ts`
- [ ] The endpoint returns a JSON list of Grok Bot templates with at least `id`, `name`, `description`, and `type` fields
- [ ] The endpoint is protected with `HARBOR_INTERNAL_KEY` authentication
- [ ] The response includes a sample template from the Grok Bot API
- [ ] The endpoint is documented in `knowledge/context.md`
- [ ] The `setup.sh` script includes the new endpoint in the embedded `worker.ts`

**Evidence the PR must attach**
- curl -H 'Authorization: Bearer $HARBOR_INTERNAL_KEY' https://<APEX_DOMAIN>/api/grokbot/templates
- Sample response: { 'templates': [ { 'id': '1', 'name': 'Marketing Prompt', 'description': 'For social media content generation', 'type': 'prompt' } ] }
- Commit message includes 'Add Grok Bot template registry endpoint'

**Out of scope**
- Implementing full Grok Bot plugin execution
- User authentication for Grok Bot templates
- Integration with NEXUS Prime UI

**Source:** [grokbot.dev — ready-to-use Grok Bot prompts, plugins & collections](https://grokbot.dev)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
