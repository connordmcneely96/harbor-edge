# Vendored skills: mattpocock/skills

| | |
|---|---|
| Source | https://github.com/mattpocock/skills |
| Pinned commit | `4ae2317ddb22b046e26455e4f9c9b3aaaf62212d` (31 Oct 2026) |
| Copied | 7 Nov 2026 for H-JYJNAE (issue #97). Byte-identical to the pinned commit; same pin as Nexus-Prime-AI-OS #57 |
| Install | Committed folders only. Nothing in `setup.sh`, the Worker build or the workflows installs or fetches them |

**Do not edit these folders.** To update them, copy again from a newer commit and change the pin above in the same PR. Harbor's own rules live in `AGENTS.md` and `CLAUDE.md`, and those win over any skill.

## Where each skill fits in Harbor

| Skill | Use in Harbor |
|---|---|
| `to-spec` | The shape the spec writer aims for (`src/spec.ts` stays the judge, with spec gate v2) |
| `to-tickets` | Splitting an L-sized spec before dispatch |
| `implement-spec`, `tdd` | The builder's method on an `intake` issue: one slice at a time, test first |
| `code-review` | The advisory reviewer (runway 42). It comments and never approves |
| `pr` | PR descriptions, including the handoff note: Changed · Passed · Remains · Next action |
| `triage` | Reading new `intake` issues |
| `diagnosing-bugs` | When a check fails twice |
| `grill-with-docs`, `domain-modeling` | Planning a change against `AGENTS.md` and `knowledge/` |
| `writing-for-agents` | Editing `AGENTS.md`, `CLAUDE.md` and GOAL contracts |

## Repo settings these skills expect

Several skills say to run `/setup-matt-pocock-skills` if they weren't given these settings. Here they are instead:

- **Issue tracker:** GitHub Issues on `connordmcneely96/harbor-edge`.
- **Labels:** `intake`, `lane:engine`, `lane:ui`.
- **Domain docs:** `AGENTS.md`, `knowledge/`, `docs/`.
- **Done:** the GOAL contract's evidence. A person merges, and deploys run only through **Deploy Harbor**.

`diagnosing-bugs/scripts/hitl-loop.template.sh` is a template. Nothing runs it.

## License (upstream MIT, copied exactly; also in `LICENSE` in this folder)

```
MIT License

Copyright (c) 2026 Matt Pocock

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

# Vendored skill: StewdioAI/blank-page (H-7D6VKE)

| | |
|---|---|
| Source | https://github.com/StewdioAI/blank-page (`skills/blank-page/`) |
| Pinned commit | `cd42b37fa7cd0a5550e51f45cc8f82f63377b98c` (4 Nov 2026) |
| Copied | 8 Nov 2026 for H-7D6VKE (issue #103). Byte-identical to the pinned commit. `LICENSE` is the repo-root MIT license (Copyright (c) 2026 Cekura, Inc.), copied into the folder |
| Install | Committed folder only. Nothing in `setup.sh`, the Worker build or the workflows installs, fetches or runs it. `scripts/find_refs.py` is upstream's reference finder (curl, ffmpeg); nothing in Harbor runs it |

**Do not edit this folder.** To update it, copy again from a newer commit and change the pin above in the same PR.

Use: turning a one-line motion / design brief into a full prompt with references and beats. It is a writing method, not a Harbor capability; registry, adapter and agent wiring are out of scope (issue #103).
