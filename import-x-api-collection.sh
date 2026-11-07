#!/usr/bin/env bash
# Imports the X API Postman collection and runs every request and test in it with Newman,
# then appends a summary of the run to run_ledger.json in the repo root (GOAL #73, NP-OBS-RUNLEDGER).
#
# Setup:  chmod +x import-x-api-collection.sh
# Usage:  ./import-x-api-collection.sh                          fetch the collection from the Postman API
#         ./import-x-api-collection.sh --collection file.json   run an exported collection file instead
#         ./import-x-api-collection.sh --environment env.json   use a Postman environment file
# Env:    POSTMAN_API_KEY   only to fetch the collection (sent as a header, never logged)
#         X_BEARER_TOKEN    passed to the collection as {{bearer_token}}; optional OAuth 1.0a:
#                           X_CONSUMER_KEY, X_CONSUMER_SECRET, X_ACCESS_TOKEN, X_TOKEN_SECRET
#         COLLECTION_UID    default 34902927-2efc5689-99c6-4ab6-8091-996f35c2fd80
#         RUN_LEDGER        default <repo>/run_ledger.json
#         NEWMAN            default "npx --yes newman@6"
#         DELAY_MS          pause between requests (X rate limits), default 1000
# Exit:   0 all passed · 1 a request or test failed · 2 could not run (logged to the ledger too)
# The ledger keeps names, methods, paths, status codes, timings and assertion results only:
# no tokens, headers, query strings or response bodies.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
COLLECTION_UID="${COLLECTION_UID:-34902927-2efc5689-99c6-4ab6-8091-996f35c2fd80}"
LEDGER="${RUN_LEDGER:-$ROOT/run_ledger.json}"
NEWMAN="${NEWMAN:-npx --yes newman@6}"
DELAY_MS="${DELAY_MS:-1000}"

collection="" environment=""
while [ $# -gt 0 ]; do
  case "$1" in
    --collection) collection="${2:?--collection needs a file}"; shift 2 ;;
    --environment) environment="${2:?--environment needs a file}"; shift 2 ;;
    -h|--help) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown argument: $1 (see --help)" >&2; exit 2 ;;
  esac
done

command -v node >/dev/null || { echo "node is required" >&2; exit 2; }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
run_id="xapi-$(date -u +%Y%m%dT%H%M%SZ)-$$"
started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
source_ref=""

# ledger <status-if-no-report> <reason> [newman-json-report]
ledger() {
  L_PATH="$LEDGER" L_RUN_ID="$run_id" L_STARTED="$started" L_SOURCE="$source_ref" \
  L_STATUS="$1" L_REASON="$2" L_REPORT="${3:-}" node --input-type=module - <<'JS'
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
const e = process.env;
const entry = {
  run_id: e.L_RUN_ID, started_at: e.L_STARTED,
  finished_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
  source: e.L_SOURCE, status: e.L_STATUS,
};
if (e.L_REASON) entry.reason = e.L_REASON;
if (e.L_REPORT && existsSync(e.L_REPORT)) {
  const { run = {}, collection = {} } = JSON.parse(readFileSync(e.L_REPORT, "utf8"));
  const s = run.stats ?? {};
  entry.collection = collection.info?.name ?? null;
  entry.totals = {
    requests: s.requests?.total ?? 0, requests_failed: s.requests?.failed ?? 0,
    assertions: s.assertions?.total ?? 0, assertions_failed: s.assertions?.failed ?? 0,
  };
  entry.items = (run.executions ?? []).map((x) => {
    const path = x.request?.url?.path;
    return {
      name: x.item?.name ?? null,
      method: x.request?.method ?? null,
      path: Array.isArray(path) ? "/" + path.map(String).join("/") : null,
      code: x.response?.code ?? null,
      ms: x.response?.responseTime ?? null,
      ...(x.requestError ? { error: String(x.requestError.message ?? x.requestError) } : {}),
      assertions: (x.assertions ?? []).map((a) => ({
        name: a.assertion, passed: !a.error, ...(a.error ? { error: String(a.error.message ?? "") } : {}),
      })),
    };
  });
  const failed = entry.totals.requests_failed || entry.totals.assertions_failed || (run.failures ?? []).length;
  entry.status = failed ? "failed" : "passed";
  delete entry.reason;
}
let ledger = { version: 1, runs: [] };
if (existsSync(e.L_PATH)) {
  try {
    const old = JSON.parse(readFileSync(e.L_PATH, "utf8"));
    if (!Array.isArray(old?.runs)) throw new Error("no runs[]");
    ledger = old;
  } catch {
    renameSync(e.L_PATH, `${e.L_PATH}.corrupt`); // keep it for a person; start a fresh ledger
  }
}
ledger.runs.push(entry);
ledger.runs = ledger.runs.slice(-200);
writeFileSync(`${e.L_PATH}.tmp`, JSON.stringify(ledger, null, 2) + "\n");
renameSync(`${e.L_PATH}.tmp`, e.L_PATH);
const t = entry.totals;
console.error(`run_ledger: ${entry.run_id} ${entry.status}` +
  (t ? ` (${t.requests} requests, ${t.assertions - t.assertions_failed}/${t.assertions} tests passed)` : ` (${entry.reason ?? ""})`) +
  ` → ${e.L_PATH}`);
JS
}

fail() { ledger error "$1"; echo "error: $1" >&2; exit 2; }

# 1. Import: fetch from the Postman API, or use a local export.
if [ -z "$collection" ]; then
  source_ref="postman:$COLLECTION_UID"
  [ -n "${POSTMAN_API_KEY:-}" ] || fail "POSTMAN_API_KEY is not set (or pass --collection file.json)"
  curl -fsS --max-time 60 -H "X-Api-Key: $POSTMAN_API_KEY" \
    "https://api.getpostman.com/collections/$COLLECTION_UID" -o "$tmp/raw.json" \
    || fail "could not fetch collection $COLLECTION_UID from the Postman API"
  # The API wraps the collection as {"collection": {...}}; Newman wants the inner object.
  node -e 'const fs=require("fs");const r=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));fs.writeFileSync(process.argv[2],JSON.stringify(r.collection??r))' \
    "$tmp/raw.json" "$tmp/collection.json" || fail "Postman API returned something that is not a collection"
  collection="$tmp/collection.json"
else
  source_ref="file:$(basename "$collection")"
  [ -f "$collection" ] || fail "collection file not found: $collection"
fi

# 2. Credentials go in a private temp environment file, not on the command line.
if [ -z "$environment" ]; then
  environment="$tmp/env.json"
  node -e '
    const map = { bearer_token: "X_BEARER_TOKEN", consumer_key: "X_CONSUMER_KEY", consumer_secret: "X_CONSUMER_SECRET",
                  access_token: "X_ACCESS_TOKEN", token_secret: "X_TOKEN_SECRET" };
    const values = Object.entries(map).filter(([, v]) => process.env[v])
      .map(([key, v]) => ({ key, value: process.env[v], type: "secret", enabled: true }));
    require("fs").writeFileSync(process.argv[1], JSON.stringify({ name: "x-api (env)", values }), { mode: 0o600 });
  ' "$environment"
elif [ ! -f "$environment" ]; then
  fail "environment file not found: $environment"
fi

# 3. Execute every request and test script in the collection.
set +e
# shellcheck disable=SC2086 # NEWMAN is a command line on purpose
$NEWMAN run "$collection" --environment "$environment" --delay-request "$DELAY_MS" \
  --timeout-request 30000 --reporters cli,json --reporter-json-export "$tmp/report.json"
code=$?
set -e

# 4. Log the result to the run ledger.
if [ -f "$tmp/report.json" ]; then
  ledger error "" "$tmp/report.json"
  exit "$code"
fi
ledger error "newman exited $code without a report"
exit 2
