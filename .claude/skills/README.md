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

---

# Vendored skills: goodnight000/api-anything and D4Vinci/Scrapling (9 Nov audit)

The 9 Nov audit of shipped links found both sources are skill packs. In Nexus, #32 (api-anything) added only a registry line and #34 (Scrapling) an adapter contract nothing calls; harbor-edge had neither. This adopts what they ship. The earlier node and adapter stay.

| | api-anything | scrapling |
|---|---|---|
| Source | https://github.com/goodnight000/api-anything (`skills/api-anything/`) | https://github.com/D4Vinci/Scrapling (`agent-skill/Scrapling-Skill/`) |
| Pinned commit | `985ae8f65f4c4918f24080bd7dbaf51fe92e6bf6` (7 Nov 2026) | `30cadb56a407fd631391441709ab792ebca52b08` (8 Nov 2026) |
| License | MIT, © 2026 Tianjun Zheng (repo-root `LICENSE`, copied into the folder) | BSD 3-Clause, © 2024 Karim shoair (`LICENSE.txt` in the folder, unchanged) |
| Copied | 9 Nov 2026, byte-identical (`cmp`) | 9 Nov 2026, byte-identical (`cmp`) |
| Install | Committed folder only; nothing in setup.sh, the Worker or workflows installs or runs it | same |
| Reuse choice | Tier 3: pinned MIT skill. Nothing is rebuilt. | Tier 3: pinned BSD-3 skill. Nothing is rebuilt. |

**Do not edit these folders.** To update them, copy again from a newer commit and change the pin above in the same PR.

| Skill | What it does | Where it fits |
|---|---|---|
| `api-anything` | Gets data from a website through its own data requests (a shared catalog of learned operations, or learn one) instead of a browser | Research and intake tasks that need structured data from a site with no public API |
| `scrapling` | Scrapes pages with HTTP, stealth browsers, JS rendering and spiders; adaptive parsing | Fetching pages the plain fetch can't read; RAG source collection |

Both skills run tools outside this repo (`npx -y api-anything`; Python `scrapling`). They are instructions only: the builder's allowed commands still decide what may run here, and api-anything's shared catalog is a third-party service.

---

# Vendored skills: the design pack from the Link Atlas (runway 295)

The design skills and repos named in the Atlas were opened at their source on 29 Dec 2026 and read for licence, size and what they run. These six are instructions only. They are copied byte for byte, with their licence in each folder.

| Skill | Source, pinned commit, licence | Use in Harbor |
|---|---|---|
| `frontend-design` | anthropics/skills `719bc4d`, Apache-2.0 | Choosing a direction for a new screen |
| `emil-design-eng` | emilkowalski/skill `3ee2f06`, MIT | Deciding whether something should move, and how |
| `mobile-native` | same | Making the app feel native on a phone |
| `break-ui` | same | Trying long names, zeros and huge counts before a pull request |
| `fix-layout-shift` | same | Screens that jump while they load |
| `make-interfaces-feel-better` | jakubkrehel/make-interfaces-feel-better `9aa32c0`, MIT | The last pass on states, spacing and icons |

Read, and not copied in:

| Source | Licence | Why not |
|---|---|---|
| superdesigndev/superdesign-skill | MIT | Works on an outside canvas service |
| cathrynlavery/diagram-design, wheresryan22/anatomy | MIT; see repo | For diagrams and figures, not app screens |
| google-labs-code/design.md | Apache-2.0 | A file format, not a skill. `DESIGN.md` follows it |

**Do not edit these folders.** `DESIGN.md` holds Harbor's own rules and wins over all of them.

---

# Vendored skills: the wider design survey (runway 296)

Beyond the Atlas links: Claude's own catalog, skills.sh, three ranked lists on GitHub and about fifteen searches, on 29 Dec 2026. Copied unchanged, licence in each folder.

| Skill | Source, pinned commit, licence | Use in Harbor |
|---|---|---|
| `gestures` | emilkowalski/skills `3ee2f06`, MIT | Dragging, flicking and letting go |
| `improve-animations` | same | Reviewing motion that exists, including what to remove |
| `accessibility` | addyosmani/web-quality-skills `afa8da9`, MIT | Reach, contrast, screen readers |
| `pwa-review` | NexFabric/pwa-review-skill `ec6b9ef`, MIT. Its tests and examples are left out | Checking the installed app. `scripts/collect.py` reads the address you give it and saves what it finds; nothing in Harbor runs it |

Google's modern-web-guidance and Vercel's web-interface-guidelines are in `skills/harbor-ui/`, because the first tells agents to run an unpinned `npx` package and the second is a rule list, not a skill.

Read, and not copied in: `dashboard-design` (abdiraimov-otabek, MIT: it ends replies with adverts for its author's products), `unslop-anything` (MIT, 58 MB), `ui-craft` (MIT, 20 MB), `web-design-guidelines` (vercel-labs/agent-skills: no licence file at its root; the rules it uses are the ones above).

---

# Vendored skills: the rest of the Atlas design packs (runway 297)

Connor asked for the well-known design packs the Atlas links name to be installed, not only read. Files copied are unchanged; what was left out is named.

| Skill | Source, pinned commit, licence | Left out, and why |
|---|---|---|
| `impeccable` | pbakaus/impeccable `98b3a9d`, Apache-2.0 | `scripts/`: its launcher downloads a program and runs it. The skill's own fallback covers this: read `PRODUCT.md` and `DESIGN.md` directly and use the written method |
| `ui-ux-pro-max` | nextlevelbuilder/ui-ux-pro-max-skill `c5bf3c9`, MIT | Its tests. `scripts/search.py` searches the local tables only |
| `hallmark` | Nutlope/hallmark `04977e1`, MIT | Scripts, pictures and its edit hook. For a new page, never an existing screen |
| `taste-brand-mark`, `taste-data-picture`, `taste-style-operations`, `taste-style-type` | Leonxlnx/taste-skill `033b4aa`, MIT | The main skill: 122 MB, and it runs a command each time an agent stops. These are its four guides that fit an app |

`diagram-design` and `anatomy` stay out: they draw diagrams and figures, not screens.
