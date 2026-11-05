---
type: spec
title: "Add media error handling and link validation"
created: 2026-11-04
source: "[[sources/2026-11-04-implement-media-error-handling-and-link-validation]]"
session: ""
nodes: []
repo: "connordmcneely96/harbor-edge"
gate: "spec-gate-v1: pass"
issue: ""
status: approved
access: team
data_class: team-note
tags: [harbor/spec]
---

📝 **Spec draft — Add media error handling and link validation** · builds in **harbor-edge** · effort S

Implement basic error handling for media loading and validate link accessibility before sharing in the system. Focus on detecting 404 errors for media files.

**Acceptance criteria**
- [ ] A new file 'src/media-validator.ts' is created with a function to check URL accessibility
- [ ] The function 'validateMediaLink' returns a boolean indicating if the link is accessible
- [ ] The route '/_intake/craft' is updated to include a test command 'validate <url>'
- [ ] A test command 'validate https://lld-team.spaces.leadershiplegacydigital.com/s/01M5VCZ41W4EZC60J0RFA53CJQ/b/963afd4ab44cb90ef420869f60d6297e137a154ad9119cacd2d7741f9008f214?name=bot-mail-parallel-demo.mp4' returns 'Link is not accessible (404)'
- [ ] The 'setup.sh' script is updated to include 'src/media-validator.ts' in the embedded files

**Evidence the PR must attach**
- Output of command 'validate https://lld-team.spaces.leadershiplegacydigital.com/s/01M5VCZ41W4EZC60J0RFA53CJQ/b/963afd4ab44cb90ef420869f60d6297e137a154ad9119cacd2d7741f9008f214?name=bot-mail-parallel-demo.mp4'
- File 'src/media-validator.ts' in the PR

**Out of scope**
- Full integration with CDN or cloud storage
- Automated link repair or flagging system
- User-facing UI changes for error messages

**Source:** [https://lld-team.spaces.leadershiplegacydigital.com/s/01M5VCZ41W4EZC60J0RFA53CJQ/b/963afd4](https://lld-team.spaces.leadershiplegacydigital.com/s/01M5VCZ41W4EZC60J0RFA53CJQ/b/963afd4ab44cb90ef420869f60d6297e137a154ad9119cacd2d7741f9008f214?name=bot-mail-parallel-demo.mp4)

🟢 Spec gate: pass (spec-gate-v1)
