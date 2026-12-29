// Runway 305: a named person merges from the app, and nobody and nothing else does.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { IntakeBrain } from "../src/intake.ts";
import { mayMerge, mergeBlock } from "../src/merge.ts";
import worker from "../src/worker.ts";

const REPO = "connordmcneely96/harbor-edge", SHA = "a".repeat(40), ME = "01M5TESTMEMBER";
const pull = (x: any = {}) => ({ number: 7, title: "t", body: "", html_url: "", additions: 1, deletions: 0, created_at: "", state: "open", draft: false, merged: false, mergeable: true, changed_files: 1, ...x, head: { sha: SHA, ref: "b", repo: { full_name: REPO }, ...x.head }, base: { ref: "main", repo: { full_name: REPO, private: false, default_branch: "main", ...x.baseRepo }, ...x.base } });
const run = (x = {}) => ({ name: "check", status: "completed", conclusion: "success" as string | null, app: { slug: "github-actions" }, ...x });
const file = [{ filename: "src/a.ts" }];

test("only an ID on the list counts, never a name, never an empty list", () => {
  assert.ok(mayMerge(`x, ${ME}`, ME));
  for (const [l, m] of [["", ME], [undefined, ME], [ME, ""], [ME, null], [ME, "Connor"], ["Connor", ME], [ME, ME.toLowerCase()]] as const) assert.equal(mayMerge(l, m), false);
});
test("green and unchanged passes; everything else says why", () => {
  const b = (p = {}, f = file, r: any = [run()]) => mergeBlock(REPO, pull(p) as never, f, r);
  assert.equal(b(), null); assert.equal(b({}, file, [run(), run({ name: "extra", conclusion: "skipped" })]), null);
  const no: [RegExp, string | null][] = [[/A check failed/, b({}, file, [run(), run({ name: "x", conclusion: "failure" })])], [/still running/, b({}, file, [run(), run({ name: "x", status: "in_progress", conclusion: null })])],
    [/hasn't passed/, b({}, file, [])], [/hasn't passed/, b({}, file, [run({ name: "other" })])], [/hasn't passed/, b({}, file, [run({ conclusion: "neutral" })])], [/hasn't passed/, b({}, file, [run({ app: { slug: "some-app" } })])], [/can't be read/, b({}, file, null)],
    [/draft/, b({ draft: true })], [/closed/, b({ state: "closed" })], [/already/, b({ merged: true })], [/private/, b({ baseRepo: { private: true } })], [/private/, b({ baseRepo: { private: undefined } })], [/into dev/, b({ base: { ref: "dev" } })],
    [/outside/, b({ head: { repo: { full_name: "evil/harbor-edge" } } })], [/outside/, b({ head: { repo: null } })], [/conflicts/, b({ mergeable: false })], [/working out/, b({ mergeable: null })], [/too many/, b({ changed_files: 200 })],
    [/workflows/, b({}, [{ filename: ".github/workflows/ci.yml" }])], [/workflows/, b({}, [{ filename: "x.yml", previous_filename: ".github/workflows/ci.yml" } as never])]];
  for (const [re, got] of no) assert.match(got ?? "allowed", re);
});

function brain(o: { p?: any; after?: any; runs?: any[]; put?: Error; members?: string } = {}) {
  const db = new DatabaseSync(":memory:"), puts: any[] = []; let tried = false;
  const ctx = { blockConcurrencyWhile: (fn: () => unknown) => fn(), storage: { sql: { exec: (q: string, ...a: unknown[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...(a as never[])) }; st.run(...(a as never[])); return { toArray: () => [] }; } }, list: async () => new Map(), get: async () => undefined, put: async () => {}, delete: async () => {}, setAlarm: async () => {}, getAlarm: async () => null } };
  const b = new IntakeBrain(ctx as never, { AGENT_KEY: "k", AGENT_ORG: "lld-team", APEX_DOMAIN: "s.example.com", INTAKE_GH_TOKEN: "t", BUILD_REPOS: REPO, INTAKE_GH_REPO: REPO, MERGE_MEMBERS: o.members ?? ME } as never) as any;
  b.gh = async (m: string, path: string, body: unknown) => { if (m === "PUT") { puts.push([path, body]); tried = true; if (o.put) throw o.put; return { merged: true }; } if (path.includes("/files")) return [{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 0 }]; if (path.includes("check-runs")) return { check_runs: o.runs ?? [run()] }; return pull(tried ? { ...o.p, ...o.after } : o.p); };
  return { b, puts };
}
describe("merging", () => {
  test("merges once, pinned to the commit shown, and records who", async () => {
    const { b, puts } = brain(); assert.equal((await b.mergePull(REPO, 7, SHA, ME, "Connor <x>\n@all")).ok, true);
    assert.equal(puts.length, 1); assert.equal(puts[0][1].sha, SHA); assert.equal(puts[0][1].merge_method, "merge"); assert.equal(puts[0][1].commit_message, `Merged from Harbor by Connor xall (member ${ME}).`);
  });
  test("a stranger, another repo, a newer commit and a red check never reach GitHub's merge", async () => {
    for (const [o, a, s] of [[{}, [REPO, 7, SHA, "other", "Connor"], 403], [{ members: "" }, [REPO, 7, SHA, ME, "C"], 403], [{}, ["evil/r", 7, SHA, ME, "C"], 404], [{ p: { head: { sha: "b".repeat(40) } } }, [REPO, 7, SHA, ME, "C"], 409], [{ runs: [run({ conclusion: "failure" })] }, [REPO, 7, SHA, ME, "C"], 409]] as any[]) {
      const { b, puts } = brain(o); assert.equal((await b.mergePull(...a)).status, s); assert.equal(puts.length, 0);
    }
  });
  test("a lost answer is settled by asking, and a refusal is said plainly", async () => {
    assert.equal((await brain({ put: new Error("GitHub PUT x → 502 "), after: { merged: true } }).b.mergePull(REPO, 7, SHA, ME, "C")).ok, true);
    assert.match((await brain({ put: new Error("GitHub PUT x → 403 no") }).b.mergePull(REPO, 7, SHA, ME, "C")).text, /isn't allowed/);
    assert.match((await brain({ put: new Error("GitHub PUT x → 409 no") }).b.mergePull(REPO, 7, SHA, ME, "C")).text, /refused/);
  });
  test("only a listed person is offered it", async () => {
    assert.deepEqual((await brain().b.pullReview(REPO, 7, ME)).merge, { sha: SHA, block: null });
    assert.equal((await brain().b.pullReview(REPO, 7, "other")).merge, undefined); assert.equal((await brain().b.pullReview(REPO, 7)).merge, undefined);
  });
  test("the door refuses agents, other sites, signed-out people and a GET", async () => {
    const env = { AGENT_ORG: "lld-team", APEX_DOMAIN: "spaces.example.com", WEB_DOMAIN: "app.example.com" } as never;
    const ask = (init: RequestInit) => worker.fetch!(new Request("https://lld-team.spaces.example.com/api/v1/pull/merge", init) as never, env, { waitUntil() {} } as never) as Promise<Response>;
    const post = (h: Record<string, string>) => ask({ method: "POST", headers: { "content-type": "application/json", ...h }, body: JSON.stringify({ repo: REPO, pr: 7, sha: SHA }) }), origin = "https://app.example.com";
    assert.equal((await ask({})).status, 405); assert.equal((await post({})).status, 403); assert.equal((await post({ origin: "https://evil.example" })).status, 403); assert.equal((await post({ origin, authorization: "Bearer k" })).status, 403); assert.equal((await post({ origin })).status, 401);
  });
  test("one caller, and the list holds IDs only", () => {
    const src = readFileSync(new URL("../src/intake.ts", import.meta.url), "utf8") + readFileSync(new URL("../src/agent.ts", import.meta.url), "utf8");
    assert.equal(src.match(/mergePull\(/g)!.length, 1, "defined once, called by no job and no agent"); assert.equal(src.match(/\/merge`/g)!.length, 1);
    const ids = /^MERGE_MEMBERS=(.*)$/m.exec(readFileSync(new URL("../harbor.config.env", import.meta.url), "utf8"))![1]!.split(",").filter(Boolean);
    for (const id of ids) assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});
