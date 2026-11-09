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
  const sent = name ? env.values.find((v) => v.key === name)?.value : ref;
  executions = [{ ...ex("Lookup", "GET", ["2", "users", "by"], sent ? 200 : 401, true), assertions: [] }];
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
    X_API_BASE: "http://127.0.0.1:9", ...extraEnv }; // preflight probe: offline in tests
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
      name: "Single Post lookup", method: "GET", path: "/2/tweets/20", code: 200, ms: 42,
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
