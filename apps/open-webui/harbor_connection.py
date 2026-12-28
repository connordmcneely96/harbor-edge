"""639G: before Open WebUI starts, point Harbor's own model connection at the current settings.

Open WebUI copies its settings into its database on the first start and never reads them from the
environment again, so a new address or key would be ignored. This updates only the connection Harbor made
(Harbor's own address, or an earlier Workers AI one). Connections, models and other settings a person added are left alone.
Any problem here is one log line; Open WebUI still starts. Values are never printed.
"""
import json
import os
import re

HARBOR_URL = re.compile(
    r"^https://(gateway\.ai\.cloudflare\.com/v1/[^/]+/[^/]+/workers-ai/v1"
    r"|api\.cloudflare\.com/client/v4/accounts/[^/]+/ai/v1)/?$"
    r"|^http://models\.harbor\.internal/v1/?$"
)
UNSET_RAG = ("", "https://api.openai.com/v1")


def plan(rows, url, key, configs):
    """The rows to change: {config key: new value}. Pure, so it can be tested without Open WebUI."""
    out = {}
    urls = list(rows.get("openai.api_base_urls") or [])
    keys = list(rows.get("openai.api_keys") or [])
    saved = dict(rows.get("openai.api_configs") or {})
    at = next((i for i, u in enumerate(urls) if HARBOR_URL.match(u or "")), None)
    if at is not None:
        keys += [""] * (len(urls) - len(keys))
        urls[at], keys[at] = url, key
        # Open WebUI files a connection's options under its position, or its address in older saves.
        old = saved.get(str(at)) or {}
        headers = {k: v for k, v in (old.get("headers") or {}).items() if not k.lower().startswith("cf-aig-")}
        headers.update((configs.get("0") or {}).get("headers") or {})
        saved[str(at)] = {**(configs.get("0") or {}), **old, "headers": headers}
        out = {"openai.api_base_urls": urls, "openai.api_keys": keys, "openai.api_configs": saved}
    rag = rows.get("rag.openai.api_base_url") or ""
    if rows.get("rag.embedding_engine") == "openai" and (
        HARBOR_URL.match(rag) or (rag in UNSET_RAG and not rows.get("rag.openai.api_key"))
    ):
        out.update({"rag.openai.api_base_url": url, "rag.openai.api_key": key})
    return {k: v for k, v in out.items() if rows.get(k) != v}


def main():
    url, key = os.environ.get("OPENAI_API_BASE_URL", ""), os.environ.get("OPENAI_API_KEY", "")
    if not (HARBOR_URL.match(url) and key and os.environ.get("DATABASE_URL")):
        return "no Harbor connection in the settings; nothing to do"
    import psycopg2

    db = psycopg2.connect(os.environ["DATABASE_URL"], connect_timeout=15)
    try:
        with db, db.cursor() as cur:
            cur.execute(
                "select count(*) from information_schema.columns "
                "where table_schema = current_schema() and table_name = 'config' and column_name in ('key', 'value')"
            )
            if cur.fetchone()[0] != 2:
                return "first start; Open WebUI reads the settings itself"
            cur.execute("select key, value from config where key like 'openai.%' or key like 'rag.%'")
            changes = plan(dict(cur.fetchall()), url, key, json.loads(os.environ.get("OPENAI_API_CONFIGS") or "{}"))
            for k, v in changes.items():
                cur.execute(
                    "update config set value = %s::json, updated_at = extract(epoch from now())::bigint where key = %s",
                    (json.dumps(v), k),
                )
            return f"updated {', '.join(sorted(changes))}" if changes else "already current"
    finally:
        db.close()


if __name__ == "__main__":
    try:
        print(f"harbor connection: {main()}", flush=True)
    except Exception as e:  # never stop Open WebUI from starting; the type only, since text could hold the address
        print(f"harbor connection: not updated ({type(e).__name__})", flush=True)
