# Notebook bridge: Harbor ↔ your Gemini / NotebookLM notebook

The **Harbor** notebook is the team's research library. Notebooks in the Gemini app and NotebookLM are the same thing: sources added in one show up in the other.

Once the bridge is on:

- Every new intake card's link (video, post, page) and a summary of the day's cards are added to the notebook **automatically**. Approved specs are added too, so the notebook keeps the full trail of what was built and why.
- In Rowboat, `@LLD Agent ask the notebook: what did we learn about durable agents?` (or **📚 Ask the notebook** in the composer) gets an answer **in the thread**, with the sources it used.
- `@LLD Agent audio overview about the spec gate` (or **🎧 Notebook audio overview**) makes an Audio Overview and tells the thread when it's ready.
- You open Gemini or NotebookLM only when you *want* to, for example to play audio or dig deeper.

## How it works

Harbor triggers `.github/workflows/notebook.yml` (a free GitHub Action), which runs `scripts/notebook_bridge.py` and reports back to Harbor at `/_intake/notebook`. The bridge uses [notebooklm-py](https://pypi.org/project/notebooklm-py/), pinned to 0.8.6. It is MIT-licensed but **unofficial**: it talks to Google's private endpoints, which can change without notice.

If the bridge breaks, Harbor posts one notice a day in #team saying how to fix it. Cards are always saved to `knowledge/` in this repo either way, so nothing is lost.

## Security: use a dedicated Google account

The bridge logs in with that account's durable login token, which is equivalent to the account password. **Never use your personal Google account.** Use an account that only owns the Harbor notebook and shares it with the team. The token lives only in GitHub Secrets and is never printed or posted.

## Setup (once, about 15 minutes; step 3 needs a computer)

1. **Create the account.** Make a new Google account, e.g. `harbor.research.lld@gmail.com`.

2. **Create and share the notebook.** Signed in as that account, open notebooklm.google.com and create a notebook named **Harbor**. The name must match `NOTEBOOK_TITLE` in `harbor.config.env`. Click **Share** and add Connor and Kurt as editors. It then appears in both of your Gemini apps (Notebooks) and NotebookLM.

3. **Log in once on a computer** (Mac, Windows or Linux, with Python 3.10+). A browser window opens; sign in as the Harbor account.
   ```bash
   pip install "notebooklm-py[headless,browser]==0.8.6"
   python -m playwright install chromium
   notebooklm login --master-token --account harbor.research.lld@gmail.com
   notebooklm auth check --test
   ```
   This writes two files to `~/.notebooklm/profiles/default/`: `master_token.json` and `storage_state.json`.

4. **Store the login in GitHub** (harbor-edge → Settings → Secrets and variables → Actions). With the GitHub CLI:
   ```bash
   gh secret set NOTEBOOKLM_MASTER_TOKEN_JSON -R connordmcneely96/harbor-edge < ~/.notebooklm/profiles/default/master_token.json
   gh secret set NOTEBOOKLM_STORAGE_JSON     -R connordmcneely96/harbor-edge < ~/.notebooklm/profiles/default/storage_state.json
   ```
   Or paste each file's contents into a **New repository secret** with those names. Then delete the two files, or keep them only on that computer.

5. **Turn it on.** Set `NOTEBOOK_BRIDGE=on` in `harbor.config.env`, then run Actions → **Deploy Harbor**.

6. **Check it.** In Rowboat, send `@LLD Agent check the notebook`. You should see "📚 Notebook bridge works: notebook **Harbor** has N source(s)."

## When it stops working

You'll see "⚠️ Notebook bridge … failed" with a login hint in #team. Redo steps 3 and 4; nothing else changes. If Google changes its private endpoints, upgrade the pinned `notebooklm-py` version in `notebook.yml` in a PR.
