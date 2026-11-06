---
type: spec
title: "Add media asset metadata schema to nodes.yaml"
created: 2026-11-05
source: "[[sources/2026-11-05-implement-media-asset-metadata-and-organization-system]]"
session: "[[S6]]"
nodes: ["[[NP-MEMORY-ARTIFACT]]", "[[NP-MEMORY-EXPORT]]", "[[NP-MEMORY-SIGNPOST]]"]
repo: "connordmcneely96/Nexus-Prime-AI-OS"
gate: "spec-gate-v1: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Add media asset metadata schema to nodes.yaml** · builds in **Nexus-Prime-AI-OS** · effort S

Define a metadata schema for media assets in the system registry to support future metadata management and categorization.

**Acceptance criteria**
- [ ] File 'architecture/nodes.yaml' contains a new node NP-MEDIA-METADATA with attributes: author, date, description, purpose, file_type
- [ ] Node NP-MEDIA-METADATA is documented in 'docs/02-architecture/system-map.md'
- [ ] Command 'npm run check' exits with 0 and validates the new node
- [ ] No existing nodes are modified or removed

**Evidence the PR must attach**
- Output of 'npm run check' showing validation success
- Diff of 'architecture/nodes.yaml' showing the new NP-MEDIA-METADATA node
- URL to 'docs/02-architecture/system-map.md' showing the new node entry

**Data contract**
```ts
type MediaMetadata = { author: string; date: string; description: string; purpose: string; file_type: string; };
```

**Out of scope**
- Implementing automated analysis tools
- Creating a centralized documentation system
- Adding UI components for media management

**Source:** [https://lld-team.spaces.leadershiplegacydigital.com/s/01M6AS8XV94MTAD3TWM251CWD5/b/a06c92b](https://lld-team.spaces.leadershiplegacydigital.com/s/01M6AS8XV94MTAD3TWM251CWD5/b/a06c92b089c6cbd991d1606f9f90704b7a8e80a210dc5a61b94e2e513f2894c1?name=7BE2636B-B801-4725-93DC-9229656D99B0.mp4)

🟢 Spec gate: pass (spec-gate-v1)
