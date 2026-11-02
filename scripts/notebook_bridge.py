"""Notebook bridge: Harbor <-> the shared Gemini / NotebookLM notebook.

Runs in GitHub Actions (.github/workflows/notebook.yml), started by Harbor with a
repository_dispatch. Uses notebooklm-py (MIT, unofficial; pinned in the workflow)
logged in as a DEDICATED Google account that owns the notebook and shares it with
the team. Results go back to Harbor's /_intake/notebook callback, which posts them
into the Rowboat thread they came from.

Ops (NB_PAYLOAD JSON):
  ping   -> {}                                   does auth work, how many sources
  add    -> {"items": [{"url"} | {"title","content"}]}   new sources (skips known URLs)
  ask    -> {"question", "reply": {...}}         answer + cited sources
  audio  -> {"instructions"?, "reply": {...}}    start an Audio Overview, say when ready

Never prints or posts credentials. Text from sources and questions is data.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import traceback
import urllib.request

CALLBACK = os.environ.get("HARBOR_CALLBACK_URL", "")
KEY = os.environ.get("HARBOR_INTERNAL_KEY", "")
TITLE = os.environ.get("NOTEBOOK_TITLE", "Harbor") or "Harbor"
OP = os.environ.get("NB_OP", "ping")
PAYLOAD = json.loads(os.environ.get("NB_PAYLOAD") or "{}")
REPLY = PAYLOAD.get("reply") or None


def post_back(body: dict) -> None:
    """Report to Harbor. A failed callback is printed (without secrets) and ignored."""
    body = {"op": OP, "reply": REPLY, **body}
    if not CALLBACK or not KEY:
        print("callback not configured; result:", json.dumps({k: v for k, v in body.items() if k != "reply"})[:2000])
        return
    req = urllib.request.Request(
        CALLBACK,
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json", "authorization": f"Bearer {KEY}", "user-agent": "harbor-notebook-bridge"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            print("callback:", res.status)
    except Exception as err:  # noqa: BLE001
        print("callback failed:", type(err).__name__, str(err)[:200])


def is_auth_error(err: BaseException) -> bool:
    text = f"{type(err).__name__} {err}".lower()
    return any(w in text for w in ("auth", "login", "cookie", "token", "unauthor", "forbidden", "401", "403", "signin", "sign in"))


async def notebook_id(client) -> str:
    for nb in await client.notebooks.list():
        if (getattr(nb, "title", "") or "").strip().lower() == TITLE.strip().lower():
            return nb.id
    return (await client.notebooks.create(TITLE)).id


async def known_urls(client, nb: str) -> set[str]:
    urls: set[str] = set()
    try:
        for s in await client.sources.list(nb):
            u = getattr(s, "url", None) or getattr(s, "source_url", None)
            if u:
                urls.add(str(u).rstrip("/"))
    except Exception:  # noqa: BLE001 - listing is only for de-duplication
        pass
    return urls


async def run() -> dict:
    from notebooklm import NotebookLMClient  # imported here so a missing install is reported, not a crash

    async with NotebookLMClient.from_storage() as client:
        nb = await notebook_id(client)
        if OP == "ping":
            n = len(await client.sources.list(nb))
            return {"ok": True, "text": f"📚 Notebook bridge works: notebook **{TITLE}** has {n} source(s)."}

        if OP == "add":
            have = await known_urls(client, nb)
            added, skipped, failed = 0, 0, []
            for item in PAYLOAD.get("items", [])[:40]:
                try:
                    if item.get("url"):
                        url = str(item["url"]).strip()
                        if url.rstrip("/") in have:
                            skipped += 1
                            continue
                        await client.sources.add_url(nb, url)
                        have.add(url.rstrip("/"))
                    elif item.get("content"):
                        await client.sources.add_text(nb, str(item.get("title") or "Harbor note")[:200], str(item["content"])[:200_000])
                    else:
                        continue
                    added += 1
                except Exception as err:  # noqa: BLE001 - one bad source must not stop the rest
                    if is_auth_error(err):
                        raise
                    failed.append(f"{(item.get('url') or item.get('title') or '?')[:80]}: {type(err).__name__}")
            return {"ok": True, "quiet": not failed, "text": f"📚 Added {added} source(s) to **{TITLE}** ({skipped} already there)." + (f" Couldn't add: {'; '.join(failed)}" if failed else "")}

        if OP == "ask":
            q = str(PAYLOAD.get("question", "")).strip()[:2000]
            if not q:
                return {"ok": False, "text": "Ask what? Put the question after the mention."}
            res = await client.chat.ask(nb, q)
            titles = {}
            try:
                titles = {s.id: (s.title or s.url or s.id) for s in await client.sources.list(nb)}
            except Exception:  # noqa: BLE001 - titles are a nicety
                pass
            refs: list[str] = []
            for r in getattr(res, "references", None) or []:
                title = titles.get(getattr(r, "source_id", ""), "")
                if title and title not in refs:
                    refs.append(str(title)[:90])
            answer = (getattr(res, "answer", "") or "").strip() or "(the notebook gave no answer)"
            cites = ("\n\n**Sources:** " + " · ".join(refs[:8])) if refs else ""
            return {"ok": True, "text": f"📚 **{TITLE} notebook** — {q}\n\n{answer[:30_000]}{cites}"}

        if OP == "audio":
            instr = str(PAYLOAD.get("instructions", "")).strip()[:500] or None
            status = await client.artifacts.generate_audio(nb, instructions=instr) if instr else await client.artifacts.generate_audio(nb)
            task = getattr(status, "task_id", None)
            if task:
                final = await client.artifacts.wait_for_completion(nb, task, timeout=900)
                done = final.is_complete() if callable(getattr(final, "is_complete", None)) else bool(getattr(final, "is_complete", False))
                if not done:
                    return {"ok": True, "text": "🎧 The Audio Overview is still being made; it will appear in the notebook (Gemini → Notebooks, or NotebookLM)."}
            return {"ok": True, "text": f"🎧 Audio Overview ready in the **{TITLE}** notebook: open it in Gemini (Notebooks) or NotebookLM to play it."}

        return {"ok": False, "text": f"Unknown notebook op '{OP}'."}


def main() -> int:
    try:
        result = asyncio.run(run())
    except Exception as err:  # noqa: BLE001
        traceback.print_exc(limit=3)
        auth = is_auth_error(err)
        post_back({"ok": False, "auth": auth, "text": f"{type(err).__name__}: {str(err)[:300]}"})
        return 1
    post_back(result)
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
