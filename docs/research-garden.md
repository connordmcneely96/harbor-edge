# The research garden (knowledge graph + memory state)

This is the digital-garden layer from the Nexus blueprint, in the style of Wanderloots / Obsidian Bases. Every source Harbor reads becomes a note in `knowledge/sources/`. Each note has **properties** that carry its memory state and **links** that place it in the knowledge graph. Approved specs get notes in `knowledge/specs/` that link back to their source.

| Property | Meaning |
|---|---|
| `status` | `carded` → `spec` → `approved` → `building` → `built` (or `skipped` / `closed`). Harbor updates it as the work moves. |
| `priority`, `wsjf`, `effort`, `lane` | From the intake score (intake-score-v1) |
| `session`, `nodes` | `[[S6]]`, `[[NP-…]]` links: the knowledge graph |
| `access`, `data_class` | `team`; `public-source` (only public text) or `team-note` (includes our own words) |
| `repo`, `issue`, `pr`, `spec` | Where it was built, linked |

**Agents read from it.** When you tap 🔨 Build, the Spec writer is given up to 5 earlier notes on the same session or nodes, so a new spec builds on what the team already learned instead of repeating it. Each GOAL issue names its library note.

**The person's words are kept.** Harbor only changes properties. Anything you write in a note's body stays.

## Looking at it (optional)

Rowboat is where things get decided. The garden is a view.

- **Obsidian** (desktop or phone): open the `knowledge/` folder of a harbor-edge clone as a vault. `Harbor.base` (Obsidian Bases) has the views **Inbox (waiting for a decision)**, **In flight**, **Built** and **All sources**. Graph view shows sources clustered by session and node. On a phone, sync the clone with the Obsidian Git plugin (or Working Copy on iOS).
- **GitHub**: browse `knowledge/sources/` in the repo.
- **The notebook**: the same sources are in the shared Gemini / NotebookLM notebook (docs/notebook-bridge.md).

## Later (queued in the plan)

- **Gamified Flow UI (H2):** XP, streaks and progress read straight from these properties.
- **Code knowledge graph (Graphify, H3 bake-off):** the same idea for the code.
- **Publishing the garden as a site.**
