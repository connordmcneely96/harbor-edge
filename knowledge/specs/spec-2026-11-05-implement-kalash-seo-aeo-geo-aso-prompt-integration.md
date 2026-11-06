---
type: spec
title: "Implement Kalash SEO/AEO/GEO/ASO Prompt Integration"
created: 2026-11-05
source: "[[sources/2026-11-05-implement-kalash-seo-aeo-geo-aso-prompt-integration]]"
session: "[[S8]]"
nodes: ["[[NP-FABRIC-REGISTRY]]", "[[NP-FABRIC-ADAPTER]]", "[[NP-FABRIC-CONFORM]]", "[[NP-FABRIC-REGISTRY]]", "[[NP-FACTORY-PACKS]]", "[[NP-FACTORY-SERVICE]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Implement Kalash SEO/AEO/GEO/ASO Prompt Integration** · builds in **Nexus-Prime-AI-OS** · effort M

Add Kalash's SEO/AEO/GEO/ASO prompts to the codebase to generate .md files and improve AI readability.

**Acceptance criteria**
- [ ] A new file 'kalash-prompts.js' is created with the two Kalash prompts for SEO/AEO/GEO/ASO.
- [ ] A command 'npm run generate-md' is added to generate .md files for each page.
- [ ] The generated .md files are placed in 'docs/pages/' with a filename matching the page route.
- [ ] The 'package.json' includes a new script 'generate-md' pointing to the generation command.
- [ ] The 'architecture/nodes.yaml' includes a new node NP-KALASH-PROMPTS with type 'feature'.

**Evidence the PR must attach**
- Output of 'npm run generate-md' showing .md files created in 'docs/pages/'.
- Content of 'kalash-prompts.js' with the two Kalash prompts.
- Command 'npm run generate-md' is listed in 'package.json' under scripts.

**Out of scope**
- Implementing the actual SEO/AEO/GEO/ASO logic from the prompts.
- Connecting to external APIs or services for SEO data.
- Styling or UI changes to the website.

**Source:** [Kalash: all you need are these 2 prompts, just add them to your codebase and watch the m](https://x.com/kalashvasaniya/status/2118328918797140331?a=g8twSuG8G_4isNR7RkE&s=19)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
