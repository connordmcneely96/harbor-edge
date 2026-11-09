// import-x-api-collection.sh (GOAL #73): runs offline with a stub Newman that writes the same
// JSON report shape Newman does, then checks what lands in run_ledger.json.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../import-x-api-collection.sh", import.meta.url));
const SECRET = "test-bearer-do-not-log";

// Stub Newman: reads the environment it was given (like Newman, it copies it into the report)
// and reports one passing request plus, when STUB_FAIL is set, one failed test.
const STUB = `
import { readFileSync, writeFileSync } from "node:fs";
const a = process.argv.slice(2);
const at = (f) => a[a.indexOf(f) + 1];
const env = JSON.parse(readFileSync(at("--environment"), "utf8"));
const col = JSON.parse(readFileSync(a[1], "utf8"));
const fail = !!process.env.STUB_FAIL;
const ex = (name, method, path, code, ok) => ({
  item: { name }, request: { method, url: { path, query: [{ key: "q", value: "x" }] } },
  response: { code, responseTime: 42 },
  assertions: [{ assertion: "Status code is 200", ...(ok ? {} : { error: { message: "expected 401 to equal 200" } }) }],
});
let executions = [ex("Single Post lookup", "GET", ["2", "tweets", "20"], 200, true)];
if (fail) executions.push(ex("User lookup me", "GET", ["2", "users", "me"], 401, false));
// STUB_CHECK_AUTH: answer 200 only if the collection-level bearer token resolves to a value in the
// environment, as X would; otherwise 401 (9 Nov: the token worked, but the collection didn't send it).
if (process.env.STUB_CHECK_AUTH) {
  const b = col.auth?.bearer;
  const ref = (Array.isArray(b) ? b.find((x) => x.key === "token")?.value : b?.token) ?? "";
  const name = /{{\s*([\w.-]+)\s*}}/.exec(ref)?.[1];
  // A collection pre-request script that fetches its own token blanks ours once it fails (9 Nov).
  const blanked = (col.event ?? []).some((x) => x.listen === "prerequest" && JSON.stringify(x).includes("oauth2/token"));
  const sent = blanked ? "" : name ? env.values.find((v) => v.key === name)?.value : ref;
  executions = [{ ...ex("Lookup", "GET", ["2", "users", "by"], sent ? 200 : 401, true), assertions: [] }];
}
// STUB_CHECK_HOST: like X tonight, 401 while the collection still calls api.twitter.com, 200 on api.x.com.
if (process.env.STUB_CHECK_HOST) {
  const legacy = JSON.stringify(col).includes("twitter");
  executions = [{ ...ex("Lookup", "GET", ["2", "users", "by"], legacy ? 401 : 200, true), assertions: [],
    request: { method: "GET", url: { host: legacy ? ["api", "twitter", "com"] : ["api", "x", "com"], path: ["2", "users", "by"] },
               header: [{ key: "Authorization", value: "Bearer " + (env.values.find((v) => v.key === "bearer_token")?.value ?? "") }] },
    response: { code: legacy ? 401 : 200, responseTime: 42, stream: { type: "Buffer", data: [...Buffer.from(JSON.stringify(legacy ? { title: "Unauthorized", detail: "Unauthorized", status: 401 } : { data: {} }))] } } }];
}
// 9 Nov live run: every request answered 401 and the collection had no tests, so Newman exited 0.
if (process.env.STUB_ALL401) executions = [1, 2, 3].map((i) => ({ ...ex("Req " + i, "GET", ["2", "users", "me"], 401, true), assertions: [] }));
writeFileSync(at("--reporter-json-export"), JSON.stringify({
  collection: { info: { name: col.info.name } },
  environment: env,
  run: {
    stats: { requests: { total: executions.length, failed: 0 }, assertions: { total: executions.reduce((n, x) => n + x.assertions.length, 0), failed: fail ? 1 : 0 } },
    executions, failures: fail ? [{}] : [],
  },
}));
process.exit(fail ? 1 : 0);
`;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "xapi-"));
  writeFileSync(join(dir, "newman-stub.mjs"), STUB);
  writeFileSync(join(dir, "collection.json"), JSON.stringify({ info: { name: "X API v2" }, item: [] }));
  return dir;
}

function run(dir, args, extraEnv = {}) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, RUN_LEDGER: join(dir, "run_ledger.json"),
    NEWMAN: `node ${join(dir, "newman-stub.mjs")}`, DELAY_MS: "0", X_BEARER_TOKEN: SECRET,
    X_API_BASE: "http://127.0.0.1:9", X_API_LEGACY_BASE: "http://127.0.0.1:9", ...extraEnv }; // preflight probes: offline in tests
  return spawnSync("bash", [SCRIPT, ...args], { env, encoding: "utf8" });
}

describe("import-x-api-collection.sh (GOAL #73)", () => {
  test("is committed executable", () => {
    // The mode git stores is what a checkout gets (chmod +x import-x-api-collection.sh, then git add).
    const r = spawnSync("git", ["ls-files", "-s", "--", SCRIPT], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) assert.match(r.stdout, /^100755 /, "chmod +x import-x-api-collection.sh");
    else assert.ok(statSync(SCRIPT).mode & 0o100, "chmod +x import-x-api-collection.sh");
  });

  test("runs the collection and appends each run to run_ledger.json", (t) => {
    const dir = setup();
    const ok = run(dir, ["--collection", join(dir, "collection.json")]);
    assert.equal(ok.status, 0, ok.stderr);
    const bad = run(dir, ["--collection", join(dir, "collection.json")], { STUB_FAIL: "1" });
    assert.equal(bad.status, 1, bad.stderr);

    const raw = readFileSync(join(dir, "run_ledger.json"), "utf8");
    t.diagnostic(`run_ledger.json after two stubbed runs:\n${raw}`);
    const { version, runs } = JSON.parse(raw);
    assert.equal(version, 1);
    assert.equal(runs.length, 2);
    const [first, second] = runs;
    assert.equal(first.status, "passed");
    assert.equal(first.source, "file:collection.json");
    assert.equal(first.collection, "X API v2");
    assert.deepEqual(first.totals, { requests: 1, requests_failed: 0, assertions: 1, assertions_failed: 0, http_failed: 0 });
    assert.deepEqual(first.items[0], {
      name: "Single Post lookup", method: "GET", host: null, path: "/2/tweets/20", auth_sent: "none", code: 200, ms: 42,
      assertions: [{ name: "Status code is 200", passed: true }],
    });
    assert.match(first.run_id, /^xapi-\d{8}T\d{6}Z-\d+$/);
    assert.equal(second.status, "failed");
    assert.deepEqual(second.items[1].assertions, [{ name: "Status code is 200", passed: false, error: "expected 401 to equal 200" }]);
    assert.ok(!raw.includes(SECRET), "token must never reach the ledger");
    assert.ok(!raw.includes("q=x") && !raw.includes('"query"'), "query strings stay out of the ledger");
  });

  test("a run where every request gets 401 is failed, not passed, and the preflight says why without the token (9 Nov)", () => {
    const dir = setup();
    writeFileSync(join(dir, "collection.json"), JSON.stringify({ info: { name: "X API v2" },
      auth: { type: "bearer", bearer: [{ key: "token", value: "{{bearer_token}}" }] },
      item: [{ name: "f", item: [{ name: "r", request: { auth: { type: "oauth1", oauth1: [{ key: "consumerKey", value: "{{consumer_key}}" }] } } }] }] }));
    const r = run(dir, ["--collection", join(dir, "collection.json")], { STUB_ALL401: "1" });
    assert.equal(r.status, 1, "an all-401 run must not exit 0");
    const raw = readFileSync(join(dir, "run_ledger.json"), "utf8");
    const last = JSON.parse(raw).runs.at(-1);
    assert.equal(last.status, "failed");
    assert.equal(last.totals.http_failed, 3);
    assert.equal(last.totals.assertions, 0);
    assert.deepEqual(last.preflight.auth.variables, [{ name: "bearer_token", provided: true }, { name: "consumer_key", provided: false }]);
    assert.deepEqual(last.preflight.auth.types, { bearer: 1, oauth1: 1 });
    assert.equal(typeof last.preflight.token.length, "number");
    assert.equal(last.preflight.probe.code, null, "probe is offline in tests");
    assert.ok(!raw.includes(SECRET), "token must never reach the ledger");
  });

  test("the token reaches the collection under whatever name its bearer auth uses (9 Nov)", () => {
    const dir = setup();
    writeFileSync(join(dir, "collection.json"), JSON.stringify({ info: { name: "X API v2" },
      auth: { type: "bearer", bearer: { token: "{{BearerToken}}" } }, item: [{ name: "r", request: {} }] }));
    const r = run(dir, ["--collection", join(dir, "collection.json")], { STUB_CHECK_AUTH: "1" });
    assert.equal(r.status, 0, r.stderr);
    const raw = readFileSync(join(dir, "run_ledger.json"), "utf8");
    const last = JSON.parse(raw).runs.at(-1);
    assert.equal(last.items[0].code, 200);
    assert.ok(last.preflight.auth.variables.some((v) => v.name === "BearerToken" && v.provided));
    assert.equal(last.preflight.auth.injected_collection_auth, false);
    assert.ok(!raw.includes(SECRET));
  });

  test("a collection with no auth of its own gets bearer auth for requests that inherit (9 Nov)", () => {
    const dir = setup();
    writeFileSync(join(dir, "collection.json"), JSON.stringify({ info: { name: "X API v2" }, item: [{ name: "r", request: {} }] }));
    const r = run(dir, ["--collection", join(dir, "collection.json")], { STUB_CHECK_AUTH: "1" });
    assert.equal(r.status, 0, r.stderr);
    const last = JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.at(-1);
    assert.equal(last.items[0].code, 200);
    assert.equal(last.preflight.auth.injected_collection_auth, true);
    assert.equal(JSON.parse(readFileSync(join(dir, "collection.json"), "utf8")).auth, undefined, "the original file is not changed");
  });

  test("switches api.twitter.com to api.x.com only when the probes show the token works there and not on the legacy host (9 Nov)", async () => {
    const { spawn } = await import("node:child_process");
    // Two stand-in X hosts in a separate process: the first answers 402 (token fine, no credits), the second 401.
    const srv = spawn(process.execPath, ["-e", `
      const http = require("node:http");
      const mk = (code, title) => http.createServer((q, r) => { r.writeHead(code, { "content-type": "application/json" }); r.end(JSON.stringify({ title })); }).listen(0, "127.0.0.1");
      const a = mk(402, "Payment Required"), b = mk(401, "Unauthorized");
      let n = 0; const ready = () => { if (++n === 2) console.log(a.address().port + " " + b.address().port); };
      a.on("listening", ready); b.on("listening", ready);`], { stdio: ["ignore", "pipe", "inherit"] });
    try {
      const [px, pt] = await new Promise((res) => srv.stdout.once("data", (d) => res(String(d).trim().split(" "))));
      const dir = setup();
      writeFileSync(join(dir, "collection.json"), JSON.stringify({ info: { name: "X API v2" },
        auth: { type: "bearer", bearer: [{ key: "token", value: "{{bearer_token}}" }] },
        item: [{ name: "r", request: { url: { raw: "https://api.twitter.com/2/users/by", host: ["api", "twitter", "com"], path: ["2", "users", "by"] } } }] }));
      const r = await new Promise((res) => { const c = spawn("bash", [SCRIPT, "--collection", join(dir, "collection.json")], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME, RUN_LEDGER: join(dir, "run_ledger.json"), NEWMAN: `node ${join(dir, "newman-stub.mjs")}`,
               DELAY_MS: "0", X_BEARER_TOKEN: SECRET, X_API_BASE: `http://127.0.0.1:${px}`, X_API_LEGACY_BASE: `http://127.0.0.1:${pt}`, STUB_CHECK_HOST: "1" } });
        c.on("close", (status) => res({ status })); });
      assert.equal(r.status, 0);
      const raw = readFileSync(join(dir, "run_ledger.json"), "utf8");
      const last = JSON.parse(raw).runs.at(-1);
      assert.equal(last.preflight.probe.code, 402);
      assert.equal(last.preflight.probe_legacy.code, 401);
      assert.equal(last.preflight.host_rewritten, "api.twitter.com → api.x.com");
      assert.deepEqual(last.preflight.hosts, { "api.twitter.com": 1 });
      assert.equal(last.items[0].host, "api.x.com");
      assert.equal(last.items[0].auth_sent, "Bearer");
      assert.ok(!raw.includes(SECRET), "token must never reach the ledger");
    } finally { srv.kill(); }
  });

  test("records the first error X sent back, and leaves the host alone without evidence", () => {
    const dir = setup();
    writeFileSync(join(dir, "collection.json"), JSON.stringify({ info: { name: "X API v2" },
      auth: { type: "bearer", bearer: [{ key: "token", value: "{{bearer_token}}" }] },
      item: [{ name: "r", request: { url: { host: ["api", "twitter", "com"] } } }] }));
    const r = run(dir, ["--collection", join(dir, "collection.json")], { STUB_CHECK_HOST: "1" });
    assert.equal(r.status, 1);
    const last = JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.at(-1);
    assert.equal(last.preflight.host_rewritten, undefined, "probes offline: no switch");
    assert.deepEqual(last.first_error, { item: "Lookup", code: 401, title: "Unauthorized", detail: "Unauthorized" });
  });

  test("OAuth 2.0 blocks with no user token become bearer in the prepared copy (9 Nov: 63 requests sent no auth)", () => {
    const dir = setup();
    writeFileSync(join(dir, "collection.json"), JSON.stringify({ info: { name: "X API v2" },
      auth: { type: "oauth2", oauth2: [{ key: "accessToken", value: "" }] },
      event: [{ listen: "prerequest", script: { exec: ["// nothing"] } }],
      item: [{ name: "f", auth: { type: "oauth2", oauth2: [] }, item: [{ name: "r", request: {} }] }] }));
    const r = run(dir, ["--collection", join(dir, "collection.json")], { STUB_CHECK_AUTH: "1" });
    assert.equal(r.status, 0, r.stderr);
    const last = JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.at(-1);
    assert.equal(last.items[0].code, 200, "the collection-level bearer now carries the token");
    assert.equal(last.preflight.auth.collection_auth, "oauth2");
    assert.equal(last.preflight.auth.oauth2_swapped, 2);
    assert.deepEqual(last.preflight.auth.scripts, { collection: [], folders: 0, requests: 0, touch_auth: false });
    assert.equal(last.preflight.auth.collection_script_disabled, true, "own bearer token and no user keys: the pre-request script is off");
  });

  test("read-only by default: write requests are skipped; empty OAuth 1.0a blocks carry the bearer token (9 Nov)", () => {
    const dir = setup();
    const col = { info: { name: "X API v2" }, auth: { type: "oauth1", oauth1: [{ key: "consumerKey", value: "{{consumer_key}}" }] },
      item: [{ name: "Lists", item: [
        { name: "Get list", request: { method: "GET" } },
        { name: "Create a list", request: { method: "POST" } },
        { name: "Delete a list", request: { method: "DELETE" } }] }] };
    writeFileSync(join(dir, "collection.json"), JSON.stringify(col));
    const r = run(dir, ["--collection", join(dir, "collection.json")], { STUB_CHECK_AUTH: "1" });
    assert.equal(r.status, 0, r.stderr);
    const last = JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.at(-1);
    assert.equal(last.items[0].code, 200, "the read carries the bearer token");
    assert.equal(last.preflight.auth.read_only, true);
    assert.equal(last.preflight.auth.skipped_writes, 2);
    assert.equal(last.preflight.auth.oauth1_swapped, 1);
    const w = run(dir, ["--collection", join(dir, "collection.json")], { STUB_CHECK_AUTH: "1", X_ALLOW_WRITES: "true" });
    const lw = JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.at(-1);
    assert.equal(lw.preflight.auth.read_only, false);
    assert.equal(lw.preflight.auth.skipped_writes, 0);
  });

  test("the collection's token-fetch script is off when we bring our own bearer token (9 Nov)", () => {
    const dir = setup();
    writeFileSync(join(dir, "collection.json"), JSON.stringify({ info: { name: "X API v2" },
      auth: { type: "bearer", bearer: [{ key: "token", value: "{{bearer_token}}" }] },
      event: [{ listen: "prerequest", script: { exec: ["pm.sendRequest({ url: 'https://api.twitter.com/oauth2/token' })"] } },
              { listen: "test", script: { exec: ["pm.test('ok', () => {})"] } }],
      item: [{ name: "r", request: { method: "GET" } }] }));
    const r = run(dir, ["--collection", join(dir, "collection.json")], { STUB_CHECK_AUTH: "1" });
    assert.equal(r.status, 0, r.stderr);
    const last = JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.at(-1);
    assert.equal(last.items[0].code, 200);
    assert.equal(last.preflight.auth.collection_script_disabled, true);
    assert.deepEqual(last.preflight.auth.scripts.collection, ["test"], "test scripts stay");
  });

  test("a bearer block with an empty token gets {{bearer_token}}; requests that still send nothing are named (9 Nov)", () => {
    const dir = setup();
    writeFileSync(join(dir, "collection.json"), JSON.stringify({ info: { name: "X API v2" },
      auth: { type: "bearer", bearer: [{ key: "token", value: "" }] }, item: [{ name: "r", request: { method: "GET" } }] }));
    const r = run(dir, ["--collection", join(dir, "collection.json")], { STUB_CHECK_AUTH: "1" });
    assert.equal(r.status, 0, r.stderr);
    const last = JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.at(-1);
    assert.equal(last.items[0].code, 200);
    assert.equal(last.preflight.auth.bearer_fixed, 1);
    const n = run(dir, ["--collection", join(dir, "collection.json")], { STUB_ALL401: "1" });
    const ln = JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.at(-1);
    assert.deepEqual(ln.no_auth_requests, ["Req 1", "Req 2", "Req 3"]);
  });

  test("logs an error run when it cannot import the collection", () => {
    const dir = setup();
    const r = run(dir, []); // no --collection and no POSTMAN_API_KEY
    assert.equal(r.status, 2);
    assert.match(r.stderr, /POSTMAN_API_KEY is not set/);
    const { runs } = JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8"));
    assert.equal(runs[0].status, "error");
    assert.equal(runs[0].source, "postman:34902927-2efc5689-99c6-4ab6-8091-996f35c2fd80");

    const missing = run(dir, ["--collection", join(dir, "nope.json")]);
    assert.equal(missing.status, 2);
    assert.equal(JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.length, 2);
  });

  test("keeps a corrupt ledger aside instead of overwriting it", () => {
    const dir = setup();
    writeFileSync(join(dir, "run_ledger.json"), "not json");
    assert.equal(run(dir, ["--collection", join(dir, "collection.json")]).status, 0);
    assert.equal(readFileSync(join(dir, "run_ledger.json.corrupt"), "utf8"), "not json");
    assert.equal(JSON.parse(readFileSync(join(dir, "run_ledger.json"), "utf8")).runs.length, 1);
  });
});
