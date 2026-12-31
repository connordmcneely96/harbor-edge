# Notebook and research garden

Part of [AGENTS.md](../../AGENTS.md), moved here word for word on 31 Dec 2026 (runway 160). The rules in AGENTS.md come first.

## Notebook bridge: the shared Gemini / NotebookLM notebook (635A anchor)

- One app, few tabs: new cards' sources and approved specs flow into the **Harbor** notebook (Gemini notebooks and NotebookLM share it), and the team asks it from Rowboat: `@LLD Agent ask the notebook: …`, `audio overview about …`, `check the notebook`, or 📚 / 🎧 in the composer. Answers land in the thread.
- Harbor sends a `repository_dispatch` (`notebook`) to the knowledge repo, where `.github/workflows/notebook.yml` runs `scripts/notebook_bridge.py` (notebooklm-py 0.8.6, pinned; unofficial). Results come back to `/_intake/notebook` (Bearer HARBOR_INTERNAL_KEY).
- It logs in as a **dedicated** Google account only (secrets `NOTEBOOKLM_MASTER_TOKEN_JSON`, `NOTEBOOKLM_STORAGE_JSON`). `NOTEBOOK_BRIDGE=on` after the setup in docs/notebook-bridge.md. A login failure posts one notice a day in #team; cards are always in `knowledge/` regardless.

## Research garden (635A organize; src/garden.ts, docs/research-garden.md)

- One note per source in `knowledge/sources/` (written by the intake run), with properties: `status` (carded → spec → approved → building → built / skipped / closed, kept current by Harbor), priority, WSJF, `session`/`nodes` as `[[links]]` (the knowledge graph), `access`/`data_class`, repo/issue/pr/spec. Approved specs get `knowledge/specs/spec-<slug>.md`. `knowledge/Harbor.base` has the Obsidian Bases views (written once; your edits are kept).
- Harbor only changes properties (`setProps`), never a note's body. The Spec writer gets up to 5 related notes (same session or nodes); GOAL issues name their library note.
