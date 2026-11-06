---
type: spec
title: "Add media asset metadata schema and file naming conventions"
created: 2026-11-05
source: "[[sources/2026-11-05-implement-media-asset-metadata-and-organization-system]]"
session: "[[S6]]"
nodes: ["[[NP-MEMORY-ARTIFACT]]", "[[NP-MEMORY-EXPORT]]", "[[NP-MEMORY-SIGNPOST]]"]
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: warn"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Add media asset metadata schema and file naming conventions** · builds in **harbor-edge** · effort M

Create a schema for media asset metadata and define file naming conventions to improve organization and categorization of media files.

**Acceptance criteria**
- [ ] File 'src/media-metadata.ts' exists with a TypeScript interface for media asset metadata
- [ ] File 'src/naming-conventions.md' contains defined file naming conventions for media assets
- [ ] A command 'npm run check-metadata-schema' exits 0 with no errors
- [ ] A command 'npm run check-naming-conventions' exits 0 with no errors

**Evidence the PR must attach**
- Output of 'npm run check-metadata-schema' showing no errors
- Output of 'npm run check-naming-conventions' showing no errors
- URL to 'src/media-metadata.ts' in the PR
- URL to 'src/naming-conventions.md' in the PR

**Data contract**
```ts
interface MediaAssetMetadata {
  id: string;
  fileName: string;
  author: string;
  date: string;
  description: string;
  purpose: string;
  tags: string[];
  fileSize: string;
  fileType: string;
}
```

**Out of scope**
- Implementation of automated analysis tools
- Centralized repository for tracking media assets
- Integration with external systems

**Source:** [https://lld-team.spaces.leadershiplegacydigital.com/s/01M6AS8XV94MTAD3TWM251CWD5/b/a06c92b](https://lld-team.spaces.leadershiplegacydigital.com/s/01M6AS8XV94MTAD3TWM251CWD5/b/a06c92b089c6cbd991d1606f9f90704b7a8e80a210dc5a61b94e2e513f2894c1?name=7BE2636B-B801-4725-93DC-9229656D99B0.mp4)

🟡 Spec gate: pass with notes (spec-gate-v1)
- • effort M: expect a larger PR
