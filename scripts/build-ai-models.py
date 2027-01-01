#!/usr/bin/env python3
"""Builds harbor-app/ai-models.json: every AI model in the open models.dev database, plus Harbor's own picks (runway 315).

    git clone https://github.com/anomalyco/models.dev /tmp/models.dev
    python3 -I scripts/build-ai-models.py /tmp/models.dev

Facts (name, licence, size, prices) come from models.dev (MIT), at the commit written in the file. Choices (which ones we
recommend, and why) come from scripts/ai-picks.json, by hand, each with the page it rests on and the day it was read.
Nothing here calls a network or a model. A price nobody lists is null, never 0: "0" is kept for a place that says it is free.
"""
import glob, json, os, re, subprocess, sys, tomllib

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(HERE, "harbor-app", "ai-models.json")
# Prices are taken only from the maker or a well-known host. A reseller nobody has checked is not a recommendation.
HOSTS = {
    "alibaba": "Alibaba", "amazon-bedrock": "Amazon Bedrock", "anthropic": "Anthropic", "azure": "Azure", "baseten": "Baseten",
    "cerebras": "Cerebras", "cloudflare-workers-ai": "Cloudflare", "cohere": "Cohere", "deepgram": "Deepgram", "deepinfra": "DeepInfra",
    "deepseek": "DeepSeek", "digitalocean": "DigitalOcean", "elevenlabs": "ElevenLabs", "fireworks-ai": "Fireworks", "google": "Google",
    "google-vertex": "Google Vertex", "groq": "Groq", "longcat": "LongCat", "minimax": "MiniMax", "mistral": "Mistral",
    "moonshotai": "Moonshot", "nebius": "Nebius", "novita-ai": "Novita", "openai": "OpenAI", "opencode": "OpenCode Zen",
    "openrouter": "OpenRouter", "perplexity": "Perplexity", "sambanova": "SambaNova", "scaleway": "Scaleway", "stepfun-ai": "StepFun",
    "togetherai": "Together", "vercel": "Vercel", "xai": "xAI", "xiaomi": "Xiaomi", "zai": "Z.ai",
}
KINDS = (("embedding", "search"), ("reranking", "search"), ("decision", "routing"), ("video", "video"), ("image", "image"), ("audio", "voice"))


def toml(path):
    with open(path, "rb") as f:
        return tomllib.load(f)


def kind(m):
    out = m.get("modalities", {}).get("output", [])
    if "text" in out:
        return "text" if not any(o.startswith(("image", "video", "audio")) for o in out) else "text and media"
    return next((name for start, name in KINDS if any(o.startswith(start) for o in out)), "other")


def price(d, side):
    p = d.get("cost", {}).get("text", {}).get(side, {}).get("price")
    return p if isinstance(p, (int, float)) and not isinstance(p, bool) and p > 0 else None


def main(src):
    models = {f[len(src) + 8:-5]: toml(f) for f in glob.glob(f"{src}/models/*/**/*.toml", recursive=True)}
    if len(models) < 500:
        sys.exit(f"only {len(models)} models read from {src}: that is not a full copy of models.dev")
    best = {}
    for host, shown in HOSTS.items():
        for f in glob.glob(f"{src}/providers/{host}/models/**/*.toml", recursive=True):
            if re.search(r"spot|batch|flex|priority", os.path.basename(f)):
                continue  # not open to every account, or slower on purpose: not the price a person will pay
            d = toml(f)
            base, i, o = d.get("base_model"), price(d, "input"), price(d, "output")
            if base not in models or i is None or o is None or d.get("status") == "deprecated":
                continue
            # OpenRouter passes on other hosts' prices, which move by the day: named only when nobody else lists the model.
            row = (host == "openrouter", round(3 * i + o, 6), shown, i, o, bool(d.get("cost", {}).get("multipliers")))
            best[base] = min(best.get(base, row), row)
    rows = []
    for key in sorted(models):
        m, b = models[key], best.get(key)
        rows.append({
            "id": key, "name": m["name"], "maker": key.split("/")[0], "kind": kind(m), "about": m["description"][:140],
            "open": bool(m["open_weights"]), "license": m.get("license"), "released": str(m["release_date"]),
            "context": m.get("limit", {}).get("context"),
            "price": {"at": b[2], "in": b[3], "out": b[4], **({"varies": True} if b[5] else {})} if b else None,
        })
    with open(os.path.join(HERE, "scripts", "ai-picks.json")) as f:
        hand = json.load(f)
    known = {r["id"] for r in rows}
    gone = [p["id"] for p in hand["picks"] if p["id"] not in known]
    if gone:
        sys.exit(f"picks that models.dev does not know: {', '.join(gone)}")
    commit = subprocess.run(["git", "-C", src, "log", "-1", "--format=%H %cs"], capture_output=True, text=True, check=True).stdout.split()
    out = {
        "v": 1, "source": {"name": "models.dev", "url": "https://github.com/anomalyco/models.dev", "license": "MIT", "commit": commit[0], "asOf": commit[1]},
        "picksReadAt": hand["readAt"], "picks": hand["picks"], "places": hand["places"], "models": rows,
    }
    with open(OUT, "w") as f:
        # One model to a line, so a later update shows what changed.
        head = json.dumps({k: v for k, v in out.items() if k != "models"}, ensure_ascii=False, indent=1)[:-2]
        f.write(head + ',\n "models": [\n' + ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows) + "\n ]\n}\n")
    print(f"{len(rows)} models, {sum(r['open'] for r in rows)} open, {sum(1 for r in rows if r['price'])} with a price; {len(hand['picks'])} picks, {len(hand['places'])} places")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1].rstrip("/"))
