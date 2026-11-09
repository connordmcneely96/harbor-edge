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
#         X_ALLOW_WRITES    "true" to also run POST/PUT/PATCH/DELETE requests. Default: read-only. The collection
#                           includes follow, block, mute, list create/delete and post actions on the real account.
# Exit:   0 all passed · 1 a request, an HTTP error (4xx/5xx) or a test failed · 2 could not run (logged too)
# Check:  before the run, one request (GET /2/users/by/username/XDevelopers) shows why X accepts or refuses
#         the token (401 = credentials, 402 = no credits, 403 = access), plus the token's shape (never its value)
#         and which {{variables}} the collection's auth uses. All of it goes in the ledger as `preflight`.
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
  L_PREFLIGHT="${preflight:-}" L_PATH="$LEDGER" L_RUN_ID="$run_id" L_STARTED="$started" L_SOURCE="$source_ref" \
  L_STATUS="$1" L_REASON="$2" L_REPORT="${3:-}" node --input-type=module - <<'JS'
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
const e = process.env;
const entry = {
  run_id: e.L_RUN_ID, started_at: e.L_STARTED,
  finished_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
  source: e.L_SOURCE, status: e.L_STATUS,
};
if (e.L_REASON) entry.reason = e.L_REASON;
if (e.L_PREFLIGHT) { try { entry.preflight = JSON.parse(e.L_PREFLIGHT); } catch { /* not JSON: leave it out */ } }
if (e.L_REPORT && existsSync(e.L_REPORT)) {
  const { run = {}, collection = {} } = JSON.parse(readFileSync(e.L_REPORT, "utf8"));
  const s = run.stats ?? {};
  entry.collection = collection.info?.name ?? null;
  entry.totals = {
    requests: s.requests?.total ?? 0, requests_failed: s.requests?.failed ?? 0,
    assertions: s.assertions?.total ?? 0, assertions_failed: s.assertions?.failed ?? 0,
  };
  // 9 Nov: which host each request went to and which auth scheme it actually sent (the scheme word only:
  // "Bearer", "OAuth", or none). For the first HTTP error, X's own error title and detail.
  let firstError = null;
  entry.items = (run.executions ?? []).map((x) => {
    const path = x.request?.url?.path;
    const host = x.request?.url?.host;
    const hdr = (Array.isArray(x.request?.header) ? x.request.header : []).find((h) => /^authorization$/i.test(h?.key ?? ""));
    const code = x.response?.code ?? null;
    if (!firstError && Number(code) >= 400) {
      try {
        const data = x.response?.stream?.data ?? x.response?.stream;
        const text = Array.isArray(data) ? Buffer.from(data.slice(0, 600)).toString("utf8") : String(data ?? "").slice(0, 600);
        const b = JSON.parse(text);
        firstError = { item: x.item?.name ?? null, code, title: String(b.title ?? b.errors?.[0]?.message ?? "").slice(0, 80), detail: String(b.detail ?? b.errors?.[0]?.code ?? "").slice(0, 160) };
      } catch { firstError = { item: x.item?.name ?? null, code, title: "", detail: "" }; }
    }
    return {
      name: x.item?.name ?? null,
      method: x.request?.method ?? null,
      host: Array.isArray(host) ? host.join(".") : host ?? null,
      path: Array.isArray(path) ? "/" + path.map(String).join("/") : null,
      auth_sent: hdr ? String(hdr.value ?? "").trim().split(/\s+/)[0] || "empty" : "none",
      code,
      ms: x.response?.responseTime ?? null,
      ...(x.requestError ? { error: String(x.requestError.message ?? x.requestError) } : {}),
      assertions: (x.assertions ?? []).map((a) => ({
        name: a.assertion, passed: !a.error, ...(a.error ? { error: String(a.error.message ?? "") } : {}),
      })),
    };
  });
  if (firstError) entry.first_error = firstError;
  // The requests that went out with no Authorization at all, by name (first 8), so the note can name them.
  const bare = entry.items.filter((i) => i.auth_sent === "none").map((i) => i.name);
  if (bare.length) entry.no_auth_requests = bare.slice(0, 8);
  // 9 Nov: a run where every request answered 401 and the collection had no tests was logged as "passed".
  // An HTTP error answer is a failed request, tests or not.
  entry.totals.http_failed = entry.items.filter((i) => Number(i.code) >= 400).length;
  const failed = entry.totals.requests_failed || entry.totals.assertions_failed || entry.totals.http_failed || (run.failures ?? []).length;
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
# 2a. How does this collection authenticate? (9 Nov: the token worked on its own, probe 402, but all 81
#     collection requests got 401, so the collection read the token under another name, or had no auth.)
#     Writes a prepared copy: the X bearer token goes into every {{variable}} the collection's bearer auth or
#     "Authorization: Bearer {{…}}" headers use, and a collection with no auth of its own gets bearer auth for
#     requests that inherit. Names and counts go to authinfo.json; values never do.
PREP_IN="$collection" PREP_OUT="$tmp/prepared.json" PREP_INFO="$tmp/authinfo.json" node --input-type=module - <<'JS' || fail "could not read the collection's auth"
import { readFileSync, writeFileSync } from "node:fs";
const e = process.env;
const c = JSON.parse(readFileSync(e.PREP_IN, "utf8"));
const VAR = /{{\s*([\w.-]+)\s*}}/g;
const types = {}, bearerVars = new Set(), oauth1Vars = new Set();
let literalBearer = 0, requests = 0;
const kv = (auth) => { const v = auth?.[auth.type]; return Array.isArray(v) ? v : v && typeof v === "object" ? Object.entries(v).map(([key, value]) => ({ key, value })) : []; };
const visit = (auth) => {
  if (!auth?.type) return;
  types[auth.type] = (types[auth.type] ?? 0) + 1;
  for (const { key, value } of kv(auth)) {
    const names = [...String(value ?? "").matchAll(VAR)].map((m) => m[1]);
    if (auth.type === "bearer" && key === "token") { names.forEach((n) => bearerVars.add(n)); if (!names.length && value) literalBearer++; }
    if (auth.type === "oauth1") names.forEach((n) => oauth1Vars.add(n));
  }
};
const headerVisit = (headers) => { for (const h of Array.isArray(headers) ? headers : []) if (/^authorization$/i.test(h.key ?? "") && /^bearer\s/i.test(String(h.value ?? ""))) for (const m of String(h.value).matchAll(VAR)) { bearerVars.add(m[1]); types["header:bearer"] = (types["header:bearer"] ?? 0) + 1; } };
visit(c.auth);
const walk = (items) => { for (const it of items ?? []) { if (it.item) { visit(it.auth); walk(it.item); } else { requests++; visit(it.request?.auth); headerVisit(it.request?.header); } } };
walk(c.item);
let injected = false;
const rootType = c.auth?.type ?? "none";
const BEARER = () => ({ type: "bearer", bearer: [{ key: "token", value: "{{bearer_token}}", type: "string" }] });
if (!c.auth || c.auth.type === "noauth") { c.auth = BEARER(); injected = true; }
// 9 Nov run 42553425759: 63 of 81 requests went out with no Authorization at all, none with Bearer.
// An OAuth 2.0 (user sign-in) block with no access token sends nothing. The app bearer token is the only
// credential we have, so in the prepared copy every oauth2 block, the collection's own included, becomes bearer.
// Endpoints that truly need a signed-in user then answer 403 (a clear reason) instead of a blank 401.
let oauth2Swapped = 0, oauth1Swapped = 0, bearerFixed = 0;
// 9 Nov run 42554268328: the remaining 401s all sent nothing under OAuth 1.0a (user) blocks with no keys.
// Without the four OAuth 1.0a keys those blocks are swapped too; with all four set they are left alone.
const userKeys = ["X_CONSUMER_KEY", "X_CONSUMER_SECRET", "X_ACCESS_TOKEN", "X_TOKEN_SECRET"].every((k) => e[k]);
// 9 Nov run 42556052665: with the token script off, the same 26 reads still sent nothing. A bearer block
// whose token is empty or a fixed string sends nothing (or the wrong thing), so every bearer block that
// doesn't point at a {{variable}} gets {{bearer_token}}.
const bearerOk = (a) => kv(a).some(({ key, value }) => key === "token" && /{{\s*[\w.-]+\s*}}/.test(String(value ?? "")));
const swap = (holder) => {
  if (holder?.auth?.type === "bearer" && !bearerOk(holder.auth)) { holder.auth = BEARER(); bearerFixed++; }
  else if (holder?.auth?.type === "oauth2") { holder.auth = BEARER(); oauth2Swapped++; }
  else if (holder?.auth?.type === "oauth1" && !userKeys) { holder.auth = BEARER(); oauth1Swapped++; }
};
swap(c);
// Read-only by default (9 Nov): requests that change the account are removed from the prepared copy.
const writes = e.X_ALLOW_WRITES === "true";
let skippedWrites = 0;
const walk2 = (items) => (items ?? []).filter((it) => {
  if (it.item) { swap(it); it.item = walk2(it.item); return true; }
  const m = String(it.request?.method ?? "GET").toUpperCase();
  if (!writes && !["GET", "HEAD", "OPTIONS"].includes(m)) { skippedWrites++; return false; }
  swap(it.request); return true;
});
c.item = walk2(c.item);
// 9 Nov run 42555196696: 21 reads sent Bearer, then 26 sent nothing, with only the collection-level
// pre-request script left that touches auth. That script fetches a bearer token from consumer_key/secret
// and signs OAuth 1.0a. With our own bearer token and no user keys it can only blank the token, so the
// prepared copy drops its pre-request scripts at the collection level (test scripts stay).
const scriptsBefore = (c.event ?? []).filter((x) => x.listen === "prerequest").length;
let collectionScriptDisabled = false;
if (e.X_BEARER_TOKEN && !userKeys && scriptsBefore) { c.event = (c.event ?? []).filter((x) => x.listen !== "prerequest"); collectionScriptDisabled = true; }
// Scripts can also set or strip auth. Record where they are and whether they touch auth (no script text).
const ev = (o) => (o?.event ?? []).filter((x) => (Array.isArray(x.script?.exec) ? x.script.exec.join("\n") : String(x.script?.exec ?? "")).trim());
const touches = (o) => ev(o).some((x) => /auth|bearer|token|authorization/i.test(Array.isArray(x.script.exec) ? x.script.exec.join("\n") : String(x.script.exec)));
let folderScripts = 0, requestScripts = 0, scriptsTouchAuth = touches(c);
const walk3 = (items) => { for (const it of items ?? []) { if (ev(it).length) { it.item ? folderScripts++ : requestScripts++; if (touches(it)) scriptsTouchAuth = true; } if (it.item) walk3(it.item); } };
walk3(c.item);
bearerVars.add("bearer_token");
writeFileSync(e.PREP_OUT, JSON.stringify(c));
const used = new Set([...JSON.stringify(c).matchAll(VAR)].map((m) => m[1]));
writeFileSync(e.PREP_INFO, JSON.stringify({ requests, collection_auth: rootType, types, injected_collection_auth: injected, oauth2_swapped: oauth2Swapped,
  oauth1_swapped: oauth1Swapped, bearer_fixed: bearerFixed, read_only: !writes, skipped_writes: skippedWrites, collection_script_disabled: collectionScriptDisabled,
  scripts: { collection: ev(c).map((x) => x.listen), folders: folderScripts, requests: requestScripts, touch_auth: scriptsTouchAuth }, literal_bearer: literalBearer,
  bearer_vars: [...bearerVars].sort(), oauth1_vars: [...oauth1Vars].sort(), variables_used: [...used].sort().slice(0, 40) }));
JS
collection="$tmp/prepared.json"

if [ -z "$environment" ]; then
  environment="$tmp/env.json"
  ENV_INFO="$tmp/authinfo.json" node -e '
    const map = { bearer_token: "X_BEARER_TOKEN", consumer_key: "X_CONSUMER_KEY", consumer_secret: "X_CONSUMER_SECRET",
                  access_token: "X_ACCESS_TOKEN", token_secret: "X_TOKEN_SECRET" };
    // Whatever names the collection gives its bearer token all get X_BEARER_TOKEN (9 Nov).
    for (const n of JSON.parse(require("fs").readFileSync(process.env.ENV_INFO, "utf8")).bearer_vars ?? []) map[n] ??= "X_BEARER_TOKEN";
    const values = Object.entries(map).filter(([, v]) => process.env[v])
      .map(([key, v]) => ({ key, value: process.env[v], type: "secret", enabled: true }));
    require("fs").writeFileSync(process.argv[1], JSON.stringify({ name: "x-api (env)", values }), { mode: 0o600 });
  ' "$environment"
elif [ ! -f "$environment" ]; then
  fail "environment file not found: $environment"
fi

# 2b. Preflight: why would X accept or refuse these credentials? Names, shapes and status codes only.
preflight="$(PF_INFO="$tmp/authinfo.json" PF_ENV="$environment" PF_COLLECTION="$collection" PF_API="${X_API_BASE:-https://api.x.com}" PF_API_LEGACY="${X_API_LEGACY_BASE:-https://api.twitter.com}" node --input-type=module - <<'JS' 2>/dev/null || echo '{}'
import { readFileSync, writeFileSync } from "node:fs";
const e = process.env;
const out = {};
const tok = e.X_BEARER_TOKEN ?? "";
out.token = tok ? {
  length: tok.length,
  x_bearer_shape: /^A{10,}/.test(tok),        // X app bearer tokens start with a long run of "A"
  whitespace: /\s/.test(tok), quotes: /["']/.test(tok), percent_encoded: /%[0-9A-F]{2}/i.test(tok),
} : null;
try {
  const info = JSON.parse(readFileSync(e.PF_INFO, "utf8"));
  const given = new Set((JSON.parse(readFileSync(e.PF_ENV, "utf8")).values ?? []).map((v) => v.key));
  out.auth = { ...info, variables: [...new Set([...info.bearer_vars, ...info.oauth1_vars])].sort().map((n) => ({ name: n, provided: given.has(n) })) };
} catch { out.auth = null; }
const probe = async (base) => {
  try {
    const r = await fetch(`${base}/2/users/by/username/XDevelopers`, { headers: { Authorization: `Bearer ${tok.trim()}` }, signal: AbortSignal.timeout(15000) });
    const body = await r.json().catch(() => ({}));
    return { code: r.status, title: String(body.title ?? body.errors?.[0]?.message ?? (r.ok ? "OK" : "")).slice(0, 80), type: String(body.type ?? "").split("/").pop().slice(0, 60) };
  } catch (err) { return { code: null, title: String(err?.name ?? "error") }; }
};
if (tok) {
  out.probe = await probe(e.PF_API);
  // 9 Nov: the token got 402 on api.x.com while every collection request got 401. Ask the legacy host too.
  out.probe_legacy = await probe(e.PF_API_LEGACY);
}
// Which hosts the collection calls, and a host switch only on evidence: the token works on api.x.com
// (anything but 401) and is refused as 401 on api.twitter.com, which the collection uses.
try {
  const text = readFileSync(e.PF_COLLECTION, "utf8");
  const hosts = {};
  for (const m of text.matchAll(/"host"\s*:\s*\[([^\]]*)\]/g)) { const h = [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join("."); hosts[h] = (hosts[h] ?? 0) + 1; }
  out.hosts = hosts;
  const legacyUsed = /api\.twitter\.com|"api"\s*,\s*"twitter"\s*,\s*"com"/.test(text);
  if (legacyUsed && out.probe?.code && out.probe.code !== 401 && out.probe_legacy?.code === 401) {
    writeFileSync(e.PF_COLLECTION, text.replace(/api\.twitter\.com/g, "api.x.com").replace(/"api"(\s*),(\s*)"twitter"(\s*),(\s*)"com"/g, '"api"$1,$2"x"$3,$4"com"'));
    out.host_rewritten = "api.twitter.com → api.x.com";
  }
} catch { /* leave hosts out */ }
console.log(JSON.stringify(out));
JS
)"
echo "preflight: $preflight" >&2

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
  # Newman exits 0 when no test fails, even if every request got 401. The ledger's verdict wins.
  status="$(node -e 'const l=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(l.runs.at(-1)?.status??"")' "$LEDGER" 2>/dev/null || true)"
  if [ "$code" = 0 ] && [ "$status" != "passed" ]; then exit 1; fi
  exit "$code"
fi
ledger error "newman exited $code without a report"
exit 2
