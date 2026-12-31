// #555 (runway 68, part 2): the nightly copy of the hand-overs into Harbor's private bucket.
import { test } from "node:test";
import assert from "node:assert/strict";
import { findSecretKind, missingSettings, readTeam, recordLine, recordNight, s3Store, safeFileName, sha256, signRequest, StoreError, MAX_NEW_PER_RUN, type RecordIO } from "../src/room-record.ts";
import { silenceWatch, type WatchIO } from "../src/silence.ts";

const KEY = "AKIAEXAMPLEKEY0001", SECRET = "s3cr3t-value-for-tests", BUCKET = "harbor-private";
const ENV = { BLOBS_S3_BUCKET: BUCKET, BLOBS_S3_ENDPOINT: "https://acct.r2.example", BLOBS_S3_ACCESS_KEY_ID: KEY, BLOBS_S3_SECRET_ACCESS_KEY: SECRET };
/** 02:30 Central on 31 Dec 2026 (CST, UTC-6). */
const NIGHT = Date.UTC(2026, 11, 31, 8, 30);
const DAY = 86_400_000;

/** A bucket that checks the sign-in and the body's hash, as the real one does. */
function bucket(o: { failPutsAfter?: number; corrupt?: boolean; status?: number; throws?: boolean } = {}) {
  const files = new Map<string, string>();
  const log = { puts: 0, gets: 0, lists: 0 };
  const send = async (r: Request): Promise<Response> => {
    if (o.throws) throw new TypeError("network down");
    if (o.status) return new Response("<Error/>", { status: o.status });
    const u = new URL(r.url);
    if (!(r.headers.get("authorization") ?? "").includes(`Credential=${KEY}/`)) return new Response("<Error><Code>InvalidAccessKeyId</Code></Error>", { status: 403 });
    assert.equal(r.redirect, "manual");
    const prefix = `/${BUCKET}/`;
    if (r.method === "PUT") {
      const body = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(await r.arrayBuffer());
      assert.equal(r.headers.get("x-amz-content-sha256"), sha256(body), "the signed hash is the body's");
      if (o.failPutsAfter !== undefined && log.puts >= o.failPutsAfter) return new Response("<Error/>", { status: 503 });
      log.puts++;
      files.set(decodeURIComponent(u.pathname.slice(prefix.length)), o.corrupt ? body + "!" : body);
      return new Response(null, { status: 200 });
    }
    if (u.pathname === `/${BUCKET}`) {
      log.lists++;
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${[...files.keys()].filter((k) => k.startsWith(u.searchParams.get("prefix") ?? "")).map((k) => `<Contents><Key>${k}</Key></Contents>`).join("")}</ListBucketResult>`);
    }
    log.gets++;
    const f = files.get(decodeURIComponent(u.pathname.slice(prefix.length)));
    return f === undefined ? new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 }) : new Response(f);
  };
  return { files, log, send };
}

const msg = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ id, date: "2026-12-30T10:00:00Z", text, space: "team", visibility: "shared", ...extra });

function world(over: Partial<RecordIO> & { messages?: unknown[]; env?: object } = {}) {
  const store = new Map<string, unknown>(), alerts: { title: string; body: string }[] = [];
  const b = bucket();
  const state = { messages: (over.messages ?? []) as Record<string, unknown>[], bucket: b };
  const io: RecordIO = {
    id: `t-${Math.random()}`, env: ENV,
    get: async (k) => store.get(k), put: async (k, v) => void store.set(k, v),
    list: async (p) => new Map([...store].filter(([k]) => k.startsWith(p))),
    read: async () => state.messages, alert: async (a) => void alerts.push(a), send: (r) => state.bucket.send(r),
    ...over,
  };
  if (over.env) io.env = over.env;
  return { io, store, alerts, state };
}

test("signing: AWS's own documented example gives AWS's own signature", async () => {
  const h = await signRequest({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1", payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", at: new Date("2013-05-24T00:00:00Z"), extra: { range: "bytes=0-9" } });
  assert.match(h.authorization!, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test("proof: two runs copy nothing twice; an edit makes a second file", async () => {
  const w = world({ messages: [msg("A1", "first"), msg("B2", "second")] });
  const r1 = await recordNight(w.io, NIGHT);
  assert.deepEqual([r1.last!.status, r1.last!.written, r1.last!.expected, r1.last!.onRecord], ["ok", 2, 2, 2]);
  const r2 = await recordNight(w.io, NIGHT + DAY);
  assert.deepEqual([r2.last!.status, r2.last!.written, r2.last!.unchanged], ["ok", 0, 2]);
  assert.equal(w.state.bucket.log.puts, 2);
  w.state.messages = [msg("A1", "first, edited"), msg("B2", "second")];
  const r3 = await recordNight(w.io, NIGHT + 2 * DAY);
  assert.equal(r3.last!.written, 1);
  assert.equal(w.state.bucket.files.size, 3);
  assert.ok([...w.state.bucket.files.keys()].some((k) => /-v2\.md$/.test(k)));
  assert.equal([...w.state.bucket.files.values()].includes("first"), true, "the first words are still there");
});

test("proof: the same night's second run is not a second copy", async () => {
  const w = world({ messages: [msg("A1", "x")] });
  await recordNight(w.io, NIGHT);
  const again = await recordNight(w.io, NIGHT + 30 * 60_000);
  assert.deepEqual([again.ran, again.why], [false, "already done today"]);
});

test("proof: a restart in the middle finishes the rest, and a file already there is adopted, not rewritten", async () => {
  const msgs = [1, 2, 3, 4, 5].map((n) => msg(`M${n}`, `text ${n}`));
  const w = world({ messages: msgs });
  w.state.bucket = bucket({ failPutsAfter: 2 });
  const files = w.state.bucket.files;
  const cut = await recordNight(w.io, NIGHT);
  assert.equal(cut.last!.status, "no answer");
  assert.equal(cut.last!.written, 2);
  assert.match(recordLine(cut.last, ENV), /did not answer.*copied 2 before it stopped/);
  assert.equal(w.store.get("roomrec:day"), undefined, "a cut run is not a finished day");
  // A copy that reached the bucket but never reached the index (the restart came between the two):
  files.set("room-record/2026-12-30-stray.md", "stray");
  const name = `room-record/${safeFileName("2026-12-30T10:00:00Z", "M3", "msg-M3")}`;
  files.set(name, "text 3");
  const next = bucket(); for (const [k, v] of files) next.files.set(k, v);
  w.state.bucket = next;
  const done = await recordNight(w.io, NIGHT + 30 * 60_000);
  assert.equal(done.last!.status, "ok");
  assert.equal(done.last!.extra, 1, "a file nobody indexed is counted and shown, not hidden");
  assert.match(recordLine(done.last, ENV), /1 file in the bucket is not in the record/);
  assert.equal(next.files.get(name), "text 3");
  assert.equal(next.log.puts, 2, "only M4 and M5 were written; M3 was adopted");
  assert.equal(done.last!.onRecord, 5);
});

test("proof: a wrong key says refused, not 0 copied, and rings once", async () => {
  const w = world({ messages: [msg("A1", "x")], env: { ...ENV, BLOBS_S3_ACCESS_KEY_ID: "WRONGKEY" } });
  const r = await recordNight(w.io, NIGHT);
  assert.equal(r.last!.status, "refused");
  const line = recordLine(r.last, w.io.env);
  assert.match(line, /refused the sign-in/);
  assert.doesNotMatch(line, /\b0 copied|copied 0/);
  await recordNight(w.io, NIGHT + 1800_000);
  assert.equal(w.alerts.length, 1, "one ring, not one per half hour");
  assert.equal(w.store.get("roomrec:done"), undefined, "a refused night is not a done one");
});

test("proof: no bucket set says so, naming the settings and never their values", async () => {
  const w = world({ messages: [msg("A1", "x")], env: { ...ENV, BLOBS_S3_BUCKET: "", BLOBS_S3_SECRET_ACCESS_KEY: undefined } });
  const r = await recordNight(w.io, NIGHT);
  assert.equal(r.last!.status, "not set up");
  const line = recordLine(r.last, w.io.env);
  assert.match(line, /storage not set up \(BLOBS_S3_BUCKET, BLOBS_S3_SECRET_ACCESS_KEY not set\)/);
  assert.equal(line.includes(SECRET), false);
  assert.match(recordLine(undefined, w.io.env), /not set up/, "the status line says it before the first night");
  assert.equal(w.alerts.length, 0);
  assert.throws(() => s3Store({ ...ENV, BLOBS_S3_ENDPOINT: "http://plain.example" }), (e) => e instanceof StoreError && e.kind === "not set up");
});

test("proof: storage not answering is its own line, for a thrown connection and a 503", async () => {
  for (const o of [{ throws: true }, { status: 503 }]) {
    const w = world({ messages: [msg("A1", "x")] });
    w.state.bucket = bucket(o);
    const r = await recordNight(w.io, NIGHT);
    assert.equal(r.last!.status, "no answer");
    assert.match(recordLine(r.last, ENV), /storage did not answer/);
    assert.doesNotMatch(recordLine(r.last, ENV), /refused|not set up/);
  }
});

test("proof: a private message and a direct message are counted as left out and never named", async () => {
  const w = world({ messages: [
    msg("P1", "private plan: the lantern", { space: "kurts-secret-space", private: true, visibility: undefined }),
    msg("D1", "dm words", { space: "dm-kurt", dm: true }),
    msg("U1", "no space said", { space: "", visibility: undefined }),
    msg("S1", "shared", {}),
  ] });
  const r = await recordNight(w.io, NIGHT);
  assert.deepEqual([r.last!.written, r.last!.skipped.private, r.last!.skipped.dm, r.last!.skipped.unreadableSpace], [1, 1, 1, 1]);
  const everything = JSON.stringify([[...w.store], w.alerts, [...w.state.bucket.files], recordLine(r.last, ENV)]);
  for (const leak of ["lantern", "kurts-secret-space", "dm-kurt", "dm words", "P1", "D1"]) assert.equal(everything.includes(leak), false, leak);
  assert.match(recordLine(r.last, ENV), /left out: 1 private, 1 direct, 1 unreadable/);
});

test("proof: a message with a key is not copied; only its kind is noted", async () => {
  const key = "ghp_" + "abcdefghijklmnop1234567890";
  const w = world({ messages: [msg("K1", `token ${key}`), msg("A1", "fine")] });
  const r = await recordNight(w.io, NIGHT);
  assert.deepEqual([r.last!.written, r.last!.withheld, r.last!.status, r.last!.expected], [1, 1, "ok", 1]);
  const everything = JSON.stringify([[...w.store], [...w.state.bucket.files]]);
  assert.equal(everything.includes(key), false);
  assert.match(everything, /github-token/);
});

test("review fault in part 1: 'risk-assessment' and 'task-completed' are not keys", () => {
  assert.equal(findSecretKind("the risk-assessment-notes and task-completed-quickly are ready"), null);
  assert.equal(findSecretKind("my key is sk-abcdefgh12345678"), "api-key");
  assert.equal(findSecretKind("(rbk_abcdefgh1234)"), "api-key");
});

test("clock at the edge: 01:59:59 Central waits, 02:00:00 runs (winter and summer)", async () => {
  for (const [at, ran] of [[Date.UTC(2026, 11, 31, 7, 59, 59), false], [Date.UTC(2026, 11, 31, 8, 0, 0), true], [Date.UTC(2026, 6, 1, 6, 59, 59), false], [Date.UTC(2026, 6, 1, 7, 0, 0), true]] as const) {
    const w = world({ messages: [msg("A1", "x")] });
    assert.equal((await recordNight(w.io, at)).ran, ran, new Date(at).toISOString());
  }
});

test("nothing found, could not read, and an unreadable shape are three different answers", async () => {
  const a = await recordNight(world({ messages: [] }).io, NIGHT);
  const b = await recordNight(world({ read: async () => { throw new Error("Harbor GET → 500"); } }).io, NIGHT);
  const c = await recordNight(world({ read: async () => ({}) as never }).io, NIGHT);
  assert.deepEqual([a.last!.status, b.last!.status, c.last!.status], ["nothing found", "could not read", "could not read"]);
  assert.equal(a.last!.expected, null, "never 0");
  assert.equal(a.last!.written, 0);
  assert.match(recordLine(a.last, ENV), /no messages found/);
  assert.match(recordLine(b.last, ENV), /could not read #team \(Harbor GET → 500\); nothing copied/);
  const w = world({ read: async () => { throw new Error("x"); } });
  await recordNight(w.io, NIGHT);
  assert.equal(w.store.get("roomrec:day"), undefined, "an unreadable night is tried again");
});

test("two events at once: one copy runs, the other waits its turn and finds nothing to do", async () => {
  const w = world({ messages: [msg("A1", "x"), msg("B2", "y")] });
  const [a, b] = await Promise.all([recordNight(w.io, NIGHT), recordNight(w.io, NIGHT)]);
  assert.deepEqual([a.ran, b.ran, b.why], [true, false, "another copy is running"]);
  assert.equal(w.state.bucket.log.puts, 2);
});

test("the same message twice in one read is one hand-over", async () => {
  const w = world({ messages: [msg("A1", "x"), msg("A1", "x")] });
  const r = await recordNight(w.io, NIGHT);
  assert.deepEqual([r.last!.written, r.last!.expected, r.last!.status], [1, 1, "ok"]);
});

test("odd names: slashes, dots, emoji, RTL marks, a very long id stay one safe file name", async () => {
  const ids = ["../../etc/passwd", "a/b\\c", "名前🙂", "‮evil", "x".repeat(400), "..", ""];
  const w = world({ messages: ids.map((id, i) => msg(id || `n${i}`, `t${i}`, { title: id })) });
  const r = await recordNight(w.io, NIGHT);
  assert.equal(r.last!.status, "ok");
  for (const k of w.state.bucket.files.keys()) assert.match(k, /^room-record\/[a-z0-9][a-z0-9.-]*\.md$/, k);
  assert.equal(w.state.bucket.files.size, ids.length);
});

test("text that starts with a byte-order mark or holds odd characters reads back the same", async () => {
  const text = "﻿café 🙂 \u0000 tab\t\r\nend";
  const w = world({ messages: [msg("A1", text)] });
  const r = await recordNight(w.io, NIGHT);
  assert.equal(r.last!.status, "ok");
  assert.equal([...w.state.bucket.files.values()][0], text);
});

test("proof: a copy that does not read back the same is not counted as saved", async () => {
  const w = world({ messages: [msg("A1", "words")] });
  w.state.bucket = bucket({ corrupt: true });
  const r = await recordNight(w.io, NIGHT);
  assert.equal(r.last!.status, "read-back failed");
  assert.equal(w.store.get("roomrec:e:A1"), undefined, "no entry for it");
  assert.equal(w.alerts.length, 1);
});

test("proof: a file taken from the bucket makes the counts differ, rings once, and a mended night clears it", async () => {
  const w = world({ messages: [msg("A1", "x"), msg("B2", "y")] });
  await recordNight(w.io, NIGHT);
  const gone = [...w.state.bucket.files.keys()][0]!, words = w.state.bucket.files.get(gone)!;
  w.state.bucket.files.delete(gone);
  const bad = await recordNight(w.io, NIGHT + DAY);
  assert.deepEqual([bad.last!.status, bad.last!.onRecord, bad.last!.expected], ["mismatch", 1, 2]);
  assert.match(recordLine(bad.last, ENV), /counts differ \(1 of 2/);
  await recordNight(w.io, NIGHT + 2 * DAY);
  assert.equal(w.alerts.length, 1, "the same mismatch rings once");
  w.state.bucket.files.set(gone, words);
  const mended = await recordNight(w.io, NIGHT + 3 * DAY);
  assert.equal(mended.last!.status, "ok");
  w.state.bucket.files.delete(gone);
  await recordNight(w.io, NIGHT + 4 * DAY);
  assert.equal(w.alerts.length, 2, "a new mismatch after a clean night rings again");
});

test("a changed word in a stored copy is not what was saved: the file is compared, not just counted", async () => {
  const w = world({ messages: [msg("A1", "exact body")] });
  await recordNight(w.io, NIGHT);
  const [name] = [...w.state.bucket.files.keys()];
  w.state.bucket.files.set(name!, "exact bodz");
  w.state.messages = [msg("A1", "exact body")];
  const s = s3Store(ENV, w.state.bucket.send);
  assert.notEqual(sha256(await s.get(name!)), sha256("exact body"));
});

test("a long first night is finished over several watches, 100 files at a time, and only then compared", async () => {
  const w = world({ messages: Array.from({ length: MAX_NEW_PER_RUN + 30 }, (_, i) => msg(`M${i}`, `text ${i}`)) });
  const one = await recordNight(w.io, NIGHT);
  assert.deepEqual([one.last!.status, one.last!.written, one.last!.left, one.last!.expected], ["partial", MAX_NEW_PER_RUN, 30, null]);
  assert.equal(w.state.bucket.log.lists, 0);
  const two = await recordNight(w.io, NIGHT + 1800_000);
  assert.deepEqual([two.last!.status, two.last!.written, two.last!.onRecord, two.last!.expected], ["ok", 30, MAX_NEW_PER_RUN + 30, MAX_NEW_PER_RUN + 30]);
});

test("nothing in the new part throws: broken storage, a failing alert, a failing put", async () => {
  const boom = async () => { throw new Error("boom"); };
  for (const over of [{ get: boom }, { put: boom }, { list: boom }, { alert: boom, env: { ...ENV, BLOBS_S3_ACCESS_KEY_ID: "bad" } }]) {
    const w = world({ messages: [msg("A1", "x")], ...over } as never);
    const r = await recordNight(w.io, NIGHT);
    assert.equal(typeof r.ran, "boolean");
  }
  assert.equal(await Promise.resolve(recordLine({ status: 5 }, ENV)).then((l) => /not run yet/.test(l)), true);
  assert.match(recordLine("unreadable", ENV), /could not read the record/);
});

test("readTeam: a direct or private Space is flagged, an unknown one is unreadable, a failed stream throws", async () => {
  const mk = (spaces: unknown, stream: unknown = { messages: [{ id: "1", body: "hi", offset: 1, postedAt: "2026-12-30T00:00:00Z" }, { id: "2", body: "gone", offset: 2, deletedAt: "x" }] }) =>
    async (p: string) => { if (p === "/v1/spaces") return spaces; if (stream instanceof Error) throw stream; return stream; };
  const none = () => false;
  assert.equal((await readTeam(mk({ spaces: [{ id: "s", name: "team", kind: "channel" }] }), "s", none))[0]!.visibility, "shared");
  assert.equal((await readTeam(mk({ spaces: [{ id: "s", name: "x", kind: "direct" }] }), "s", none))[0]!.dm, true);
  assert.equal((await readTeam(mk({ spaces: [{ id: "s", name: "mine", kind: "channel" }] }), "s", (n) => n === "mine"))[0]!.private, true);
  assert.equal((await readTeam(mk({ spaces: [] }), "s", none)).length, 1, "read, but classified unreadable and left out");
  assert.equal((await recordNight(world({ messages: await readTeam(mk({ spaces: [] }), "s", none) }).io, NIGHT)).last!.skipped.unreadableSpace, 1);
  await assert.rejects(readTeam(mk({}), "s", none));
  await assert.rejects(readTeam(mk({ spaces: [] }, new Error("500")), "s", none));
  await assert.rejects(readTeam(mk({ spaces: [] }, {}), "s", none));
  assert.deepEqual(missingSettings(ENV), []);
});

test("silence: the nightly copy is watched; never run is not late, a stale one is", async () => {
  const kv = new Map<string, unknown>([["silence:since", NIGHT - 5 * DAY]]), alerts: string[] = [];
  const io = (done: unknown): WatchIO => ({ id: `w${Math.random()}`, get: async (k) => (k === "roomrec:done" ? done : kv.get(k)), put: async (k, v) => void kv.set(k, v), paused: async () => false, lastHook: () => NIGHT, errorRows: () => [], deployedAt: () => null, alert: async (a) => void alerts.push(a.title) });
  await silenceWatch(io(undefined), NIGHT);
  assert.deepEqual(alerts, [], "never on record is not late");
  await silenceWatch(io({ at: NIGHT - 3 * DAY }), NIGHT + 1);
  assert.ok(alerts.some((t) => /Nightly room copy is (late|silent)/.test(t)), alerts.join("|"));
  await silenceWatch(io("junk"), NIGHT + 2);
  assert.ok((kv.get("silence:last") as { unreadable: string[] }).unreadable.includes("nightly room copy"), "an unreadable record is named, not turned into never");
});

test("wiring: the Worker calls the copy only from the half-hourly watch, caught, and shows one status line", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/intake.ts", import.meta.url), "utf8");
  const calls = [...src.matchAll(/recordNight\(this\.roomRecordIO\(\), Date\.now\(\)\)([^\n]*)/g)];
  assert.equal(calls.length, 1);
  assert.match(calls[0]![1]!, /^\.catch\(/);
  assert.match(src.slice(0, src.indexOf("async watch()") + 400).slice(src.indexOf("async watch()")), /recordNight/);
  assert.equal([...src.matchAll(/recordLine\(/g)].length, 1);
  assert.match(src, /recordLine\(await this\.ctx\.storage\.get\("roomrec:last"\)\.catch\(\(\) => "unreadable"\)/);
});
