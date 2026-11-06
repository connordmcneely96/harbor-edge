---
type: spec
title: "Implement Kalash SEO/AEO/GEO/ASO Prompt Integration"
created: 2026-11-05
source: "[[sources/2026-11-05-implement-kalash-seo-aeo-geo-aso-prompt-integration]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]", "[[NP-FABRIC-REGISTRY]]", "[[NP-FACTORY-PACKS]]", "[[NP-FACTORY-SERVICE]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Implement Kalash SEO/AEO/GEO/ASO Prompt Integration** · builds in **harbor-edge** · effort M

Add Kalash's SEO/AEO/GEO/ASO prompts to the codebase to generate .md files for AI readability and indexing.

**Acceptance criteria**
- [ ] A new file 'kalash-prompts.ts' is added to 'src/intake.ts' with the two Kalash prompts.
- [ ] A command 'node src/generate-md-pages.ts' is added to 'setup.sh' and runs during deployment.
- [ ] The file 'src/generate-md-pages.ts' is created and embedded in 'setup.sh' with the correct content.
- [ ] The 'harbor.config.env' includes a new environment variable 'KALASH_PROMPTS_URL' pointing to the Kalash prompts source.
- [ ] A test file 'test/generate-md-pages.test.ts' is added and runs with 'npm test'.
- [ ] The 'setup.sh' script includes a check for 'KALASH_PROMPTS_URL' and fails if missing.

**Evidence the PR must attach**
- Output of 'node src/generate-md-pages.ts' showing .md files are generated.
- Commit diff showing 'kalash-prompts.ts' and 'src/generate-md-pages.ts' are added.
- Output of 'npm test' confirming 'generate-md-pages.test.ts' passes.
- URL: 'https://<APEX_DOMAIN>/_intake/pause?key=...' with expected response 'Intake paused'.

**Out of scope**
- Implementing the actual SEO/AEO/GEO/ASO logic from the prompts.
- Integrating with external SEO tools or services.
- Adding UI for managing prompts or generated files.

**Source:** [Kalash: all you need are these 2 prompts, just add them to your codebase and watch the m](https://x.com/kalashvasaniya/status/2118328918797140331?a=g8twSuG8G_4isNR7RkE&s=19)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • touches deploy config (bindings, workflows, secrets or deploys): the builder will stop and ask unless you approve that part
- • effort M: expect a larger PR
