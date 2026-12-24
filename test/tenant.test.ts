// The tenant seam (src/tenant.ts): one place names a brain, and an unknown tenant gets nothing.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { agentOf, brainName, intakeOf, tenantOfHost } from "../src/tenant.ts";

const APEX = "spaces.example.com";
const ns = () => ({ idFromName: (n: string) => n, get: (id: string) => id });
const env = (home?: string) => ({ AGENT_ORG: home, INTAKE: ns(), AGENT_BRAIN: ns() }) as never;

describe("tenant seam", () => {
  test("the host names the tenant; the apex, deeper, foreign and look-alike hosts name none", () => {
    assert.equal(tenantOfHost("lld-team.spaces.example.com", APEX), "lld-team");
    assert.equal(tenantOfHost("LLD-Team.spaces.example.com", APEX), "lld-team");
    for (const h of [APEX, `a.b.${APEX}`, "lld-team.example.com", `lld-teamspaces.example.com`, `-a.${APEX}`, `a_b.${APEX}`, `lld-team.${APEX}.evil.com`]) assert.equal(tenantOfHost(h, APEX), null, h);
    assert.equal(tenantOfHost("a.b", ""), null);
  });
  test("the home tenant keeps its original brains, so no data moves", () => {
    assert.equal(intakeOf(env("lld-team")), "intake");
    assert.equal(agentOf(env("lld-team")), "brain");
    assert.equal(intakeOf(env()), "intake", "no AGENT_ORG set: same as before");
  });
  test("two tenants never share a name, even one called intake or brain", () => {
    const names = ["home", "a", "b", "intake", "brain"].flatMap((t) => [brainName("intake", t, "home"), brainName("brain", t, "home")]);
    assert.equal(new Set(names).size, names.length);
    assert.throws(() => brainName("intake", "a:b", "home"));
  });
  test("a tenant that isn't on is refused, never handed the home brain", () => {
    for (const t of ["other", "", "LLD-TEAM"]) {
      assert.throws(() => intakeOf(env("lld-team"), t), /is not on/);
      assert.throws(() => agentOf(env("lld-team"), t), /is not on/);
    }
  });
  test("no other file names a Durable Object for a brain", () => {
    const dir = new URL("../src/", import.meta.url);
    const hits = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "tenant.ts").filter((f) => /(INTAKE|AGENT_BRAIN)\s*\.\s*(idFromName|getByName|newUniqueId)/.test(readFileSync(new URL(f, dir), "utf8")));
    assert.deepEqual(hits, []);
  });
});
