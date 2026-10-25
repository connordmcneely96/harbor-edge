# Knowledge → Sprints

How research from NotebookLM, Gemini, ChatGPT or Claude becomes sprint work. Everything here is done from a phone.

```
knowledge/inbox/   raw drops (one file per source/session)
        │  an AI reads the inbox and extracts what matters
        ▼
knowledge/digest.md   one prioritized list: insight → why it matters → proposed sprint item
        │  you two pick
        ▼
sprints/sprint-NN-*.md   feature matrix rows + acceptance criteria
        │
        ▼
Rowboat Space "Roadmap"   the live copy you both discuss; agents edit it over MCP
```

## 1. Drop raw material into `inbox/`

- **NotebookLM / Gemini:** Share or Export → copy the text. In the GitHub app, open `knowledge/inbox/` → **+** → Create file → paste.
- **ChatGPT / Claude:** ask for a summary, then paste it the same way. Or ask a connected agent to commit it.
- Name files `YYYY-MM-DD-source-topic.md`, e.g. `2026-10-26-notebooklm-harbor-auth.md`.
- Put one line at the top: `Source: <link or notebook name>`.

## 2. Digest (paste this prompt into any AI with repo access)

> Read every file in `knowledge/inbox/` not yet listed in `knowledge/digest.md`. For each useful insight, add a row to the table in `knowledge/digest.md`: Insight · Source file · Why it matters for the MVP · Proposed sprint item · Priority (P0/P1/P2) · Owner (Engine = Creator A / UI Canvas = Creator B). Merge duplicates. P0 means it blocks the MVP demo in `sprints/sprint-01-mvp.md` §4. Don't edit the inbox files. Open a PR.

## 3. Promote to a sprint

> From `knowledge/digest.md`, take the rows we marked ✅ and add them to the current sprint file: a Feature Matrix row plus checkbox acceptance criteria. Keep the existing format. Open a PR.

## 4. Mirror into Rowboat

Once Harbor is live, ask Claude (connected over MCP) to post the sprint file into your Space:

> Create or update the file `roadmap.md` in the "Roadmap" Space with the contents of `sprints/sprint-01-mvp.md`, then post a 2-line summary in the stream.
