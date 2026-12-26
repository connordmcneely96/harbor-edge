// 639F / 639G · Set up Orbit and chat: what it makes, what it never replaces, and what never leaks.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APPS, adminUrl, appUrl, orbitOwnerLink, prepareDatabase, setUp, workerSecrets } from "../scripts/apps-setup.mjs";

const DIRECT = "postgresql://owner:secret@ep-x-pooler.us-east-2.aws.neon.tech/harbor?sslmode=require";
const env = { NEON_DIRECT_URL: DIRECT, APEX_DOMAIN: "spaces.example.com" };
/** A stand-in Postgres: records what ran, answers what it is told exists. */
const fakePg = ({ version = 180001, db = null, role = false } = {}) => {
  const ran = [], urls = [];
  const connect = async (url) => (urls.push(url), {
    end: async () => {},
    query: async (sql) => {
      ran.push(sql);
      if (sql.startsWith("SHOW")) return { rows: [{ server_version_num: String(version) }] };
      if (sql.includes("pg_database")) return { rows: db ? [db] : [] };
      if (sql.includes("pg_roles")) return { rows: role ? [{}] : [] };
      return { rows: [] };
    },
  });
  return { connect, ran, urls };
};
const fakeSecrets = (have = []) => {
  const put = new Map();
  return { put, names: async () => new Set([...have, ...put.keys()]), secrets: { names: async () => new Set([...have, ...put.keys()]), put: async (k, v) => void put.set(k, v) } };
};
const link = "https://orbit.spaces.example.com/setup?token=tok";

describe("addresses", () => {
  test("the app gets its own login and database, and never the pooler", () => {
    assert.equal(appUrl(DIRECT, APPS.orbit, "pw"), "postgresql://orbit_app:pw@ep-x.us-east-2.aws.neon.tech/orbit?sslmode=require");
    assert.equal(new URL(adminUrl(DIRECT, "openwebui")).pathname, "/openwebui");
    assert.doesNotMatch(adminUrl(DIRECT), /pooler/);
  });
});

test("26 Dec: the connection is always encrypted, and Orbit is a version that can do that", () => {
  assert.match(appUrl("postgresql://o:p@ep-x.neon.tech/harbor", APPS.orbit, "pw"), /sslmode=require$/);
  assert.match(appUrl("postgresql://o:p@127.0.0.1:5599/harbor?sslmode=require", APPS.orbit, "pw"), /sslmode=require$/);
  const [, major, minor, patch] = readFileSync(new URL("../apps/orbit/Dockerfile", import.meta.url), "utf8").match(/^FROM ghcr\.io\/coollabsio\/orbit:(\d+)\.(\d+)\.(\d+)$/m).map(Number);
  assert.ok(major > 0 || minor > 5 || (minor === 5 && patch >= 1), "0.5.0 and older can't reach Neon");
});

describe("database", () => {
  test("a new one has the text order Orbit insists on, and is closed to everyone else", async () => {
    const pg = fakePg();
    await prepareDatabase(pg.connect, DIRECT, APPS.orbit);
    assert.ok(pg.ran.some((q) => /^CREATE DATABASE orbit OWNER orbit_app .*LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C\.UTF-8'/.test(q)));
    assert.ok(pg.ran.includes("REVOKE ALL ON DATABASE orbit FROM PUBLIC"));
  });
  test("an old Postgres, or a database someone else made, is refused before anything changes", async () => {
    for (const o of [{ version: 160004 }, { db: { owner: "someone", provider: "b" } }, { db: { owner: "orbit_app", provider: "c" } }]) {
      const pg = fakePg(o);
      await assert.rejects(prepareDatabase(pg.connect, DIRECT, APPS.orbit), /Nothing was changed/);
      assert.equal(pg.ran.some((q) => /^(CREATE|ALTER|GRANT|REVOKE|DROP)/.test(q)), false);
    }
  });
  test("nothing is ever dropped", () => {
    assert.doesNotMatch(readFileSync(new URL("../scripts/apps-setup.mjs", import.meta.url), "utf8"), /\b(DROP|TRUNCATE|DELETE FROM)\b/);
  });
});

describe("set-up", () => {
  test("first run saves both values, then sends the owner link", async () => {
    const s = fakeSecrets(), sent = [], masked = [];
    const line = await setUp("orbit", { env, connect: fakePg().connect, secrets: s.secrets, orbit: () => ({ link }), send: async (_, t) => { assert.equal(s.put.size, 2, "saved first"); sent.push(t); }, mask: (v) => masked.push(v) });
    assert.deepEqual([...s.put.keys()].sort(), ["ORBIT_APP_KEY", "ORBIT_DATABASE_URL"]);
    assert.equal(Buffer.from(s.put.get("ORBIT_APP_KEY"), "base64").length, 32);
    assert.match(sent[0], /setup\?token=/);
    for (const v of [...s.put.values(), link]) { assert.ok(masked.includes(v)); assert.equal(line.includes(v), false); }
  });
  test("a second run changes nothing; a new link keeps the key", async () => {
    const s = fakeSecrets(["ORBIT_APP_KEY", "ORBIT_DATABASE_URL"]);
    const base = { env, connect: fakePg({ role: true, db: { owner: "orbit_app", provider: "b" } }).connect, secrets: s.secrets, orbit: () => ({ link }), send: async () => {} };
    assert.match(await setUp("orbit", base), /Nothing was changed/);
    assert.equal(s.put.size, 0);
    await setUp("orbit", { ...base, newLink: true });
    assert.deepEqual([...s.put.keys()], ["ORBIT_DATABASE_URL"]);
  });
  test("asking for a new link never leaves a running Orbit with an old password, even when it fails", async () => {
    const s = fakeSecrets(["ORBIT_APP_KEY", "ORBIT_DATABASE_URL"]);
    const pg = fakePg({ role: true, db: { owner: "orbit_app", provider: "b" } });
    await assert.rejects(setUp("orbit", { env, connect: pg.connect, secrets: s.secrets, newLink: true, orbit: () => { throw new Error("down"); } }), /down/);
    const password = pg.ran.find((q) => q.startsWith("ALTER ROLE")).match(/PASSWORD '([^']+)'/)[1];
    assert.equal(new URL(s.put.get("ORBIT_DATABASE_URL")).password, password);
  });
  test("chat says what it still needs from a person, and turns vectors on", async () => {
    const pg = fakePg(), s = fakeSecrets();
    assert.match(await setUp("chat", { env, connect: pg.connect, secrets: s.secrets }), /OPEN_WEBUI_AI_KEY/);
    assert.ok(pg.ran.includes("CREATE EXTENSION IF NOT EXISTS vector"));
    assert.match(await setUp("chat", { env: { ...env, OPEN_WEBUI_AI_KEY: "k" }, connect: pg.connect, secrets: s.secrets }), /Open WebUI/);
    assert.equal(s.put.get("OPEN_WEBUI_AI_KEY"), "k");
  });
});

describe("Orbit's own commands", () => {
  const v = { url: "postgresql://orbit_app:pw@h/orbit", key: "KEY=", origin: "https://orbit.spaces.example.com" };
  test("tables first, then the link; a link to another address is not sent", () => {
    const calls = [];
    assert.deepEqual(orbitOwnerLink(v, (a) => (calls.push(a.join(" ")), { status: 0, stdout: link, stderr: "" })), { link });
    assert.deepEqual(calls, ["migrate run", "setup-token rotate"]);
    assert.throws(() => orbitOwnerLink(v, () => ({ status: 0, stdout: "https://evil.example.com/setup?token=t", stderr: "" })));
  });
  test("an owner already there is not an error; a failure hides the address and the key", () => {
    assert.deepEqual(orbitOwnerLink(v, (a) => (a[0] === "migrate" ? { status: 0, stdout: "", stderr: "" } : { status: 1, stdout: "", stderr: "orbit: setup has already been completed" })), { done: true });
    assert.deepEqual(orbitOwnerLink(v, (a) => (a[0] === "migrate" ? { status: 0, stdout: "", stderr: "" } : { status: 1, stdout: "", stderr: "orbit: session or token is invalid or expired" })), { done: true }, "0.6.0's words");
    assert.throws(() => orbitOwnerLink(v, () => ({ status: 1, stdout: "", stderr: `orbit: can't open ${v.url} with ${v.key}\nRecovery: x` })), (e) => /can't open \[database\] with \[key\]/.test(e.message));
  });
});

test("Cloudflare not answering stops the run before anything is made", async () => {
  const s = workerSecrets({ CLOUDFLARE_ACCOUNT_ID: "a", CLOUDFLARE_API_TOKEN: "t" }, async () => new Response("{}", { status: 403 }), "harbor-edge");
  const pg = fakePg();
  await assert.rejects(setUp("orbit", { env, connect: pg.connect, secrets: s }), /Nothing was changed/);
  assert.equal(pg.ran.length, 0);
});

test("the workflow is manual, read-only on the repo, and never runs beside a deploy", () => {
  const y = readFileSync(new URL("../.github/workflows/apps-setup.yml", import.meta.url), "utf8");
  assert.match(y, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(y, /^  (push|schedule|pull_request)/m);
  assert.match(y, /contents: read/);
  assert.match(y, /group: deploy-harbor/);
});
