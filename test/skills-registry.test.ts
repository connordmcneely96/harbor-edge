// 632E · the skills registry (runway 22): generated from the committed folders, listed by the agent.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error plain .mjs script, no types
import { buildRegistry, frontmatter, registryJson, registryTs } from "../scripts/build-registry.mjs";
import { SKILLS, SKILLS_VERSION, findSkill, renderSkill, renderSkills, skillsIntent, testStatus, versionAge } from "../src/skills.ts";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

const reg = await buildRegistry();

describe("skills registry is generated, not hand-written", () => {

  test("skills/registry.json and src/skills-data.ts match a fresh scan of the folders", () => {
    assert.equal(read("skills/registry.json"), registryJson(reg), "run `npm run registry`");
    assert.equal(read("src/skills-data.ts"), registryTs(reg), "run `npm run registry`, then update setup.sh");
    assert.deepEqual(SKILLS, reg.skills);
    assert.equal(SKILLS_VERSION, reg.version);
  });

  test("every skill has a file, a description and a unique id", () => {
    assert.ok(reg.skills.length >= 3);
    assert.equal(new Set(reg.skills.map((s: { id: string }) => s.id)).size, reg.skills.length);
    for (const s of reg.skills) {
      assert.ok(existsSync(join(ROOT, s.path)), s.path);
      assert.ok(s.description.length > 10, `${s.id} needs a description`);
    }
  });

  test("every vendored skill names its source, a full commit pin and a license", () => {
    const vendored = reg.skills.filter((s: { kind: string }) => s.kind === "vendored");
    assert.ok(vendored.length >= 1);
    for (const s of vendored) {
      assert.match(s.source, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/, s.id);
      assert.match(s.pin, /^[0-9a-f]{40}$/, s.id);
      assert.ok(s.license, s.id);
      assert.ok(s.path.startsWith(".claude/skills/"));
    }
    for (const s of reg.skills.filter((x: { kind: string }) => x.kind === "harbor")) {
      assert.ok(s.path.startsWith("skills/"));
      assert.equal(s.source, undefined);
    }
  });

  test("the registry holds no secret-looking text and no instructions-to-fetch", () => {
    const text = read("skills/registry.json");
    assert.doesNotMatch(text, /rbk_[A-Za-z0-9]{8,}|sk-[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{20,}/);
  });

  test("frontmatter reads quoted, plain and folded values", () => {
    assert.deepEqual(frontmatter('---\nname: a\ndescription: "Use: when x."\n---\n'), { name: "a", description: "Use: when x." });
    assert.equal(frontmatter("---\nname: b\ndescription: >\n  one\n  two\nmetadata:\n  credits:\n    skill: z\n---\n").description, "one two");
    assert.equal(frontmatter("no frontmatter"), null);
  });
});

describe("skills in Rowboat (@LLD Agent skills)", () => {
  test("the message must be just the command", () => {
    assert.deepEqual(skillsIntent("skills"), { kind: "list" });
    assert.deepEqual(skillsIntent("list skills."), { kind: "list" });
    assert.deepEqual(skillsIntent("skills registry"), { kind: "list" });
    assert.deepEqual(skillsIntent("registry"), { kind: "list" });
    assert.deepEqual(skillsIntent("skill tdd"), { kind: "show", name: "tdd" });
    assert.deepEqual(skillsIntent("show skill `harbor-ship`"), { kind: "show", name: "harbor-ship" });
    assert.equal(skillsIntent("what skills should I learn this year?"), null);
    assert.equal(skillsIntent("build this skill in harbor-edge"), null);
    assert.equal(skillsIntent("tools"), null);
    assert.equal(skillsIntent("skill ../../etc/passwd"), null);
  });

  test("the list names every skill, each pack's source and the MCP allowlist", () => {
    const out = renderSkills(["grokbot", "everyapp"]);
    for (const s of SKILLS) assert.ok(out.includes(`\`${s.id}\``), s.id);
    assert.match(out, /mattpocock\/skills · MIT · `4ae2317`/);
    assert.match(out, /`grokbot`, `everyapp`/);
    assert.match(out, /2 MCP servers/);
    assert.equal((out.match(/🧰/g) ?? []).length, 1, "one status glyph per message");
    assert.ok(out.length < 3500, "fits a phone message");
    assert.match(renderSkills([]), /MCP allowlist:\*\* empty/);
  });

  test("one skill shows its file, source and pin; an unknown name is refused", () => {
    const out = renderSkill("scrapling", "connordmcneely96/harbor-edge");
    assert.match(out, /upstream name `scrapling-official`/);
    assert.match(out, /https:\/\/github\.com\/connordmcneely96\/harbor-edge\/blob\/main\/\.claude\/skills\/scrapling\/SKILL\.md/);
    assert.match(out, /BSD-3-Clause/);
    assert.equal(findSkill("scrapling-official")?.id, "scrapling");
    assert.match(renderSkill("to-spec"), /only when a person asks/);
    assert.match(renderSkill("harbor-ship", "not a repo"), /File: `skills\/harbor-ship\/SKILL\.md`/);
    assert.match(renderSkill("nope"), /^🔴 No skill named `nope`/);
  });
});

describe("check words and version age (runway 178, part 2)", () => {
  const base = { id: "x", name: "x", kind: "harbor", path: "skills/x/SKILL.md", description: "d", onRequestOnly: false } as const;
  const day = (d: string) => new Date(`${d}T12:00:00Z`);

  test("every real skill matches its saved copy, and nobody is named who is not on record", () => {
    assert.ok(SKILLS.every((s) => s.fingerprint && s.checkedFingerprint === s.fingerprint), "run `npm run registry` after re-pinning");
    const none = SKILLS.filter((x) => !x.checkedBy).length;
    if (none) assert.match(renderSkills([]), new RegExp(`${none} same as the saved copy with no person on record`));
    const tdd = findSkill("tdd")!;
    assert.match(renderSkill("tdd", undefined, [{ ...tdd, checkedBy: undefined }]), /Check: same as the saved copy · no person is on record/);
    assert.match(renderSkill("tdd", undefined, [{ ...tdd, checkedBy: "Connor", checkedOn: "2026-12-01" }]), /Check: same as checked .*by Connor/);
  });

  test("changed, never checked and could not compare keep the words of skill-card", () => {
    const list = [
      { ...base, id: "a", name: "a", fingerprint: "f2", checkedFingerprint: "f1" },
      { ...base, id: "b", name: "b", fingerprint: "f1" },
      { ...base, id: "c", name: "c", checkedFingerprint: "f1" },
    ];
    assert.match(renderSkill("a", undefined, list), /Check: changed since checked/);
    assert.match(renderSkill("b", undefined, list), /Check: never checked/);
    assert.match(renderSkill("c", undefined, list), /Check: could not compare/);
    const text = renderSkills([], list);
    assert.match(text, /`a` \(changed since checked\)/);
    assert.match(text, /1 changed since checked, 1 never checked, 1 could not compare/);
  });

  test("under three days is 'new, wait a little'; the edge, a missing date and a future date are each said as they are", () => {
    const e = { ...base, fingerprint: "f", checkedFingerprint: "f" };
    const age = (on: string | undefined, now: Date) => versionAge({ ...e, ...(on ? { checkedOn: on } : {}) }, now);
    assert.match(age("2027-01-01", day("2027-01-02")), /1 day ago.*new, wait a little/);
    assert.match(age("2027-01-01", new Date("2027-01-03T23:59:59Z")), /2 days ago.*new, wait a little/);
    assert.doesNotMatch(age("2027-01-01", new Date("2027-01-04T00:00:00Z")), /wait a little/);
    assert.equal(age(undefined, day("2027-01-05")), "age not on record");
    assert.match(age("2027-01-09", day("2027-01-05")), /in the future/);
    assert.equal(age("2027-13-45", day("2027-01-05")), "age not on record");
    assert.match(age("2027-01-01", new Date("nope")), /age not on record/);
    assert.match(versionAge({ ...e, checkedFingerprint: "other", checkedOn: "2027-01-01" }, day("2027-01-02")), /not on record/);
  });
});

describe("tried against not having it (runway 159)", () => {
  const e = { id: "t", name: "t", kind: "harbor" as const, path: "skills/t/SKILL.md", description: "A test skill.", onRequestOnly: false, fingerprint: "f" };

  test("today every real skill says 'not tested'", () => {
    assert.ok(SKILLS.length > 3);
    for (const s of SKILLS) assert.equal(testStatus(s).words, "not tested", s.id);
    assert.match(renderSkill(SKILLS[0]!.id), /Tried against not having it: not tested/);
    assert.match(renderSkills([]), new RegExp(`0 with a verdict for today's version, ${SKILLS.length} not tested`));
  });

  test("a verdict belongs to one version: a changed skill loses it", () => {
    const tried = { ...e, evalVerdict: "helps", evalFingerprint: "f", evalRanBy: "Ann", evalModel: "m1", evalTriggers: "not tried" };
    assert.equal(testStatus(tried).words, "helps");
    assert.match(renderSkill("t", undefined, [tried]), /Tried against not having it: helps · starting: not tried · by Ann, m1/);
    const changed = { ...tried, fingerprint: "g" };
    assert.equal(testStatus(changed).words, "tested before it changed (was: helps)");
    assert.doesNotMatch(renderSkills([], [changed]), /harms/);
  });

  test("harms shows in the list, only for the version that was tried", () => {
    const harms = { ...e, evalVerdict: "harms", evalFingerprint: "f" };
    assert.match(renderSkills([], [harms]), /`t`.* ⚠️ harms:/);
    assert.doesNotMatch(renderSkills([], [{ ...harms, fingerprint: "g" }]), /⚠️ harms/);
  });

  test("could not read, could not compare and not tested are three answers", () => {
    assert.match(testStatus({ ...e, evalError: "bad json" }).words, /could not read the results \(bad json\)/);
    assert.match(testStatus({ ...e, evalVerdict: "helps", evalFingerprint: "f", fingerprint: undefined }).words, /could not be read/);
    assert.match(testStatus({ ...e, evalVerdict: "helps" }).words, /not on record/);
    assert.match(testStatus({ ...e, evalVerdict: "great", evalFingerprint: "f" }).words, /unknown verdict/);
    assert.equal(testStatus(e).words, "not tested");
  });
});
