// setup.sh step 9 · the DNS line says what happened: made, already there, or couldn't look.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../setup.sh", import.meta.url), "utf8");
const step = src.slice(src.indexOf("# ── 9. Proxied DNS"), src.indexOf("# ── 10."));
/** Runs step 9 alone, with curl standing in for Cloudflare. */
const run = (dns) => {
  const curl = `curl() { case "$*" in *zones?name=*) echo '{"result":[{"id":"z"}]}';; *"-X POST"*) echo posted >&2;; *) ${dns};; esac; }`;
  const r = spawnSync("bash", ["-euo", "pipefail", "-c", `log(){ echo "LOG $*"; }; warn(){ echo "WARN $*"; }\n${curl}\nCLOUDFLARE_API_TOKEN=t ZONE_NAME=example.com APEX_DOMAIN=s.example.com\n${step}`], { encoding: "utf8", env: { PATH: `${process.execPath.replace(/\/node$/, "")}:${process.env.PATH}` } });
  return { out: r.stdout, made: (r.stderr.match(/posted/g) ?? []).length, status: r.status, err: r.stderr };
};

test("a refused read is a warning, never 'already exists', and the deploy goes on", () => {
  const r = run("return 22");
  assert.equal(r.status, 0, r.err);
  assert.equal((r.out.match(/WARN DNS: couldn't check/g) ?? []).length, 2);
  assert.doesNotMatch(r.out, /already exists/);
  assert.equal(r.made, 0);
});
test("a record that is there is left alone", () => {
  const r = run(`echo '{"result":[{}],"result_info":{"count":1}}'`);
  assert.equal((r.out.match(/already exists/g) ?? []).length, 2);
  assert.equal(r.made, 0);
});
test("a missing record is made", () => {
  const r = run(`echo '{"result":[],"result_info":{"count":0}}'`);
  assert.equal(r.status, 0, r.err);
  assert.equal((r.out.match(/LOG DNS: created/g) ?? []).length, 2);
});
