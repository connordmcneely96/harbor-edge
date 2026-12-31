// Runway 207, part 1: the "Automated by" line and the weekly cap.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { label, mayPost, strip, type PostRecord } from "../src/auto-label.ts";

const H = { helper: "Harbor helper", person: "Connor" };
const LINE = "Automated by Harbor helper, checked by Connor";

describe("label", () => {
  test("adds one plain last line", () => {
    const r = label("Hello world", H);
    assert.equal(r.status, "labelled");
    if (r.status === "labelled") {
      assert.equal(r.text, `Hello world\n${LINE}`);
      assert.equal(r.text.split("\n").at(-1), LINE);
    }
  });

  test("a post with no person is refused, whatever the empty looks like", () => {
    for (const person of ["", "   ", "\n\t", "none", "N/A", "​", undefined, null, 5]) {
      const r = label("Hello", { helper: "Harbor helper", person });
      assert.deepEqual(r, { status: "refused", reason: "no-person" }, String(person));
    }
    assert.deepEqual(label("Hello", undefined), { status: "refused", reason: "no-person" });
    assert.deepEqual(label("Hello", null), { status: "refused", reason: "no-person" });
  });

  test("a post with no helper is refused", () => {
    assert.deepEqual(label("Hello", { helper: " ", person: "Connor" }), { status: "refused", reason: "no-helper" });
  });

  test("not labelled twice, also after the platform mangled it", () => {
    const once = label("Hello", H);
    assert.equal(once.status, "labelled");
    const text = (once as { text: string }).text;
    const again = label(text, H);
    assert.equal(again.status, "already");
    assert.equal((again as { text: string }).text, text);
    const mangled = text.replace(/ /g, " ").replace("\n", "\r\n");
    assert.equal(label(mangled, H).status, "already");
  });

  test("empty and non-text posts are not labelled", () => {
    assert.deepEqual(label("", H), { status: "refused", reason: "empty-post" });
    assert.deepEqual(label("  \n ", H), { status: "refused", reason: "empty-post" });
    assert.equal(label(undefined, H).status, "unreadable");
    assert.equal(label(42, H).status, "unreadable");
  });

  test("names with odd characters stay on one line and read back the same", () => {
    const r = label("Post", { helper: "Grok\nBot ‮", person: "Zoë O’Brien, Jr.\r\n" });
    assert.equal(r.status, "labelled");
    const text = (r as { text: string }).text;
    assert.equal(text.split("\n").length, 2);
    const s = strip(text);
    assert.equal(s.status, "found");
    if (s.status === "found") {
      assert.equal(s.text, "Post");
      assert.equal(s.person, "Zoë O’Brien, Jr.");
    }
  });

  test("a name that imitates the label is refused, and an over-long one too", () => {
    assert.equal((label("x", { helper: "A, checked by B", person: "C" }) as { reason: string }).reason, "bad-name");
    assert.equal((label("x", { helper: "H", person: "Automated by Z" }) as { reason: string }).reason, "bad-name");
    assert.equal((label("x", { helper: "H", person: "p".repeat(500) }) as { reason: string }).reason, "bad-name");
  });
});

describe("strip", () => {
  test("a label is found after smart quotes", () => {
    const r = label("Fine", { helper: "Bob's helper", person: "Anne \"A\" Lee" });
    const text = (r as { text: string }).text;
    const smart = text.replace("'", "’").replace(/"/g, "”");
    const s = strip(smart);
    assert.equal(s.status, "found");
    assert.equal((s as { text: string }).text, "Fine");
  });

  test("found after changed spaces and line breaks", () => {
    const variants = [
      "Post\r\nAutomated  by Harbor helper,   checked by Connor",
      "Post\n\nAutomated by Harbor helper, checked by Connor  \n\n",
      "Post Automated by Harbor helper, checked by Connor",
      "Post\nAutomated by Harbor helper,\nchecked by Connor",
      "Post\nAutomated\nby Harbor helper, checked by Connor",
      "Post\nautomated by Harbor helper, Checked By Connor",
      "Post Automated by Harbor helper, checked by Connor",
      "Post\nAutomated by Harbor​ helper, checked by Connor",
    ];
    for (const v of variants) {
      const s = strip(v);
      assert.equal(s.status, "found", JSON.stringify(v));
      assert.equal((s as { text: string }).text, "Post", JSON.stringify(v));
    }
  });

  test("nothing found, a half label and an unreadable input are three different answers", () => {
    assert.deepEqual(strip("Just a post"), { status: "none", text: "Just a post" });
    assert.equal(strip("Hello\nAutomated by Harbor helper, checked by ").status, "none");
    assert.equal(strip("Hello\nAutomated by Harbor helper").status, "none");
    assert.equal(strip(undefined).status, "unreadable");
    assert.equal(strip(null).status, "unreadable");
    assert.equal(strip(7).status, "unreadable");
    assert.deepEqual(strip(""), { status: "none", text: "" });
  });

  test("prose that only sounds like the label is kept; only the last line counts", () => {
    const prose = "We were automated by hand, checked by nobody much.\nMore words here.";
    assert.equal(strip(prose).status, "none");
    const s = strip(`Automated by script, checked by Sam is how we work.\nBody\n${LINE}`);
    assert.equal(s.status, "found");
    assert.equal((s as { text: string }).text, "Automated by script, checked by Sam is how we work.\nBody");
  });
});

// ---------- mayPost ----------

const NYC = "America/New_York";
const post = (draft: string, at: string, extra: Partial<PostRecord> = {}): PostRecord => ({
  account: "@acme",
  kind: "reply",
  draft,
  status: "posted",
  postedAt: at,
  ...extra,
});
const caps = (perWeek: number, timeZone = "UTC") => ({ timeZone, account: "@acme", kind: "reply", perWeek });

describe("mayPost", () => {
  // 2026-03-04 is a Wednesday.
  const now = "2026-03-04T12:00:00Z";

  test("the post at the cap is allowed and the next is not", () => {
    const two = [post("a", "2026-03-02T09:00:00Z"), post("b", "2026-03-03T09:00:00Z")];
    const ok = mayPost(two, now, caps(3));
    assert.deepEqual(ok, { status: "allowed", used: 2, cap: 3, left: 1 });
    const three = [...two, post("c", "2026-03-04T09:00:00Z")];
    const no = mayPost(three, now, caps(3));
    assert.equal(no.status, "refused");
    if (no.status === "refused") {
      assert.equal(no.used, 3);
      assert.equal(no.opensAt, "2026-03-09T00:00:00.000Z");
    }
  });

  test("Sunday 23:59 and Monday 00:00 are different weeks", () => {
    const h = [post("a", "2026-03-01T23:59:00Z")]; // Sunday
    assert.equal(mayPost(h, "2026-03-01T23:59:30Z", caps(1)).status, "refused");
    assert.equal(mayPost(h, "2026-03-02T00:00:00Z", caps(1)).status, "allowed"); // Monday
    const mon = [post("b", "2026-03-02T00:00:00Z")];
    assert.equal(mayPost(mon, "2026-03-01T23:59:59Z", caps(1)).status, "allowed"); // before it
  });

  test("the week follows the caller's time zone, not UTC", () => {
    // Sunday 23:59 in New York (EST, UTC-5) is Monday 04:59 UTC.
    const h = [post("a", "2026-03-02T04:59:00Z")];
    assert.equal(mayPost(h, "2026-03-02T05:00:00Z", caps(1, NYC)).status, "allowed"); // Monday 00:00 local
    assert.equal(mayPost(h, "2026-03-02T04:59:30Z", caps(1, NYC)).status, "refused");
    assert.equal(mayPost(h, "2026-03-02T05:00:00Z", caps(1, "UTC")).status, "refused");
  });

  test("also when the clocks change", () => {
    // Spring forward: Sunday 8 Mar 2026 02:00 EST -> 03:00 EDT. Monday 9 Mar 00:00 EDT = 04:00Z.
    const sun = [post("a", "2026-03-09T03:59:00Z")]; // Sunday 23:59 EDT
    assert.equal(mayPost(sun, "2026-03-09T03:59:30Z", caps(1, NYC)).status, "refused");
    assert.equal(mayPost(sun, "2026-03-09T04:00:00Z", caps(1, NYC)).status, "allowed");
    const before = mayPost([post("b", "2026-03-04T15:00:00Z")], "2026-03-05T15:00:00Z", caps(1, NYC));
    assert.equal(before.status, "refused");
    if (before.status === "refused") assert.equal(before.opensAt, "2026-03-09T04:00:00.000Z");
    // Fall back: Sunday 1 Nov 2026 02:00 EDT -> 01:00 EST. Monday 2 Nov 00:00 EST = 05:00Z.
    const fall = [post("c", "2026-11-02T04:59:00Z")]; // Sunday 23:59 EST
    assert.equal(mayPost(fall, "2026-11-02T05:00:00Z", caps(1, NYC)).status, "allowed");
    assert.equal(mayPost(fall, "2026-11-02T04:59:59Z", caps(1, NYC)).status, "refused");
    const o = mayPost([post("d", "2026-10-28T15:00:00Z")], "2026-10-28T16:00:00Z", caps(1, NYC));
    if (o.status === "refused") assert.equal(o.opensAt, "2026-11-02T05:00:00.000Z");
    else assert.fail("expected refused");
  });

  test("a zone ahead of UTC, and a half-hour zone", () => {
    const h = [post("a", "2026-03-01T13:59:00Z")]; // Sunday 23:59 in Sydney (UTC+11 in March)
    assert.equal(mayPost(h, "2026-03-01T13:59:30Z", caps(1, "Australia/Sydney")).status, "refused");
    assert.equal(mayPost(h, "2026-03-01T13:00:00Z", caps(1, "Australia/Sydney")).status, "refused");
    assert.equal(mayPost(h, "2026-03-01T13:00:00Z", caps(1, "Asia/Kolkata")).status, "refused");
    const k = [post("k", "2026-03-01T18:29:00Z")]; // Sunday 23:59 in Kolkata (UTC+5:30)
    assert.equal(mayPost(k, "2026-03-01T18:30:00Z", caps(1, "Asia/Kolkata")).status, "allowed");
  });

  test("a draft counts only when posted", () => {
    const h = [
      post("a", "2026-03-02T09:00:00Z", { status: "draft" }),
      post("b", "2026-03-02T09:00:00Z", { status: "queued" }),
      post("c", "2026-03-02T09:00:00Z", { status: "failed" }),
      { account: "@acme", kind: "reply", draft: "d", status: "draft" } as PostRecord, // no time: fine, not posted
    ];
    assert.deepEqual(mayPost(h, now, caps(1)), { status: "allowed", used: 0, cap: 1, left: 1 });
  });

  test("the same draft sent twice is one post", () => {
    const h = [post("a", "2026-03-02T09:00:00Z"), post("a", "2026-03-02T09:00:05Z"), post(" a ", "2026-03-03T09:00:00Z")];
    assert.deepEqual(mayPost(h, now, caps(2)), { status: "allowed", used: 1, cap: 2, left: 1 });
    // sent last week and again this week: it belongs to the week it first went out
    const resend = [post("z", "2026-02-25T09:00:00Z"), post("z", "2026-03-03T09:00:00Z")];
    assert.equal((mayPost(resend, now, caps(1)) as { used: number }).used, 0);
    // a different account or kind is a different post
    const other = [post("a", "2026-03-02T09:00:00Z", { account: "@other" }), post("a", "2026-03-02T09:00:00Z", { kind: "thread" })];
    assert.equal((mayPost(other, now, caps(5)) as { used: number }).used, 0);
  });

  test("each account and kind has its own count", () => {
    const h = [post("a", "2026-03-02T09:00:00Z", { account: "@other" }), post("b", "2026-03-02T09:00:00Z", { kind: "thread" })];
    assert.equal(mayPost(h, now, caps(1)).status, "allowed");
    assert.equal(mayPost(h, now, { ...caps(1), account: "@other" }).status, "refused");
  });

  test("cap 0 refuses and says it never opens; empty history is a real 0", () => {
    assert.deepEqual(mayPost([], now, caps(0)), { status: "refused", used: 0, cap: 0, opensAt: null, opensAtMs: null });
    assert.deepEqual(mayPost([], now, caps(2)), { status: "allowed", used: 0, cap: 2, left: 2 });
  });

  test("a cap that is not on record is unreadable, not zero and not unlimited", () => {
    for (const perWeek of [undefined, null, "3", -1, 1.5, NaN, Infinity]) {
      assert.equal(mayPost([], now, { ...caps(1), perWeek }).status, "unreadable", String(perWeek));
    }
  });

  test("history that cannot be read is never counted as 0", () => {
    for (const h of [undefined, null, "x", {}, [null], [{}], [{ account: "@acme", kind: "reply" }]]) {
      assert.equal(mayPost(h, now, caps(1)).status, "unreadable", JSON.stringify(h));
    }
    assert.equal(mayPost([post("a", "yesterday")], now, caps(1)).status, "unreadable");
    assert.equal(mayPost([post("a", "2026-03-02T09:00:00")], now, caps(1)).status, "unreadable"); // no zone
    assert.equal(mayPost([post("", "2026-03-02T09:00:00Z")], now, caps(1)).status, "unreadable");
    assert.equal(mayPost([{ account: "@acme", kind: "reply", draft: "a", status: "posted" }], now, caps(1)).status, "unreadable");
  });

  test("a bad clock, caps or zone is unreadable", () => {
    assert.equal(mayPost([], "not a time", caps(1)).status, "unreadable");
    assert.equal(mayPost([], NaN, caps(1)).status, "unreadable");
    assert.equal(mayPost([], new Date("x"), caps(1)).status, "unreadable");
    assert.equal(mayPost([], now, caps(1, "Mars/Olympus")).status, "unreadable");
    assert.equal(mayPost([], now, { ...caps(1), timeZone: "" }).status, "unreadable");
    assert.equal(mayPost([], now, { ...caps(1), account: " " }).status, "unreadable");
    assert.equal(mayPost([], now, undefined).status, "unreadable");
  });

  test("accepts a number or Date for the time, and names with odd characters", () => {
    const odd = "@Zoë‮_名前";
    const h = [{ account: odd, kind: "reply", draft: "😀", status: "posted", postedAt: Date.parse("2026-03-02T09:00:00Z") }];
    const c = { timeZone: "UTC", account: odd.normalize("NFD"), kind: "reply", perWeek: 1 };
    assert.equal(mayPost(h, new Date("2026-03-04T12:00:00Z"), c).status, "refused");
  });

  test("a restart in the middle: the same history gives the same answer", () => {
    const h = [post("a", "2026-03-02T09:00:00Z")];
    assert.deepEqual(mayPost(h, now, caps(1)), mayPost(JSON.parse(JSON.stringify(h)), now, caps(1)));
  });

  test("it does not change what it is given", () => {
    const h = [post("a", "2026-03-02T09:00:00Z")];
    const copy = JSON.stringify(h);
    mayPost(h, now, caps(1));
    assert.equal(JSON.stringify(h), copy);
  });
});

// ---------- part 2: keeping, approving, the weekly limit ----------
import { DatabaseSync } from "node:sqlite";
import { approveDraft, approvedWords, draftsText, offerDraft, rejectDraft, unlabelDraft, checkedDraft, copyDraft, copyDraftCommand, PER_WEEK, type Sql } from "../src/auto-label.ts";

const mkSql = (): Sql => {
  const db = new DatabaseSync(":memory:");
  return { exec: (q: string, ...b: any[]) => { const st = db.prepare(q); if (/^\s*SELECT/i.test(q)) return { toArray: () => st.all(...b) as Record<string, unknown>[] }; st.run(...b); return { toArray: () => [] }; } };
};
const spec = (n: string, d = "one") => ({ title: `Spec ${n}`, description: d, acceptance: ["a"], evidence: ["b"], out_of_scope: [] });
const WED = Date.UTC(2026, 11, 30, 18); // Wednesday 30 Dec 2026
const P = { name: "Connor", person: true };

describe("drafts: approve, limit, edit", () => {
  test("an agent's tap, or a tap nobody can name, never adds the label", () => {
    const s = mkSql();
    offerDraft(s, "i1", spec("1"), "H-AAAAAA", false);
    for (const person of [false, undefined as any, "yes" as any]) {
      assert.equal(approveDraft(s, "i1", { name: "Grok", person }, WED).result, "not-checked");
    }
    assert.match(draftsText(s, WED), /1 waiting, 0 copied/);
    const ok = approveDraft(s, "i1", P, WED);
    assert.equal(ok.result, "approved");
    if (ok.result === "approved") assert.equal(ok.text.split("\n").at(-1), "Automated by Spec writer, checked by Connor");
  });

  test("the sixth draft in a week waits and names the day; next Monday there is room", () => {
    const s = mkSql();
    for (let i = 1; i <= PER_WEEK + 1; i++) offerDraft(s, `i${i}`, spec(String(i)), `H-${i}`, false);
    for (let i = 1; i <= PER_WEEK; i++) assert.equal(approveDraft(s, `i${i}`, P, WED + i).result, "approved");
    const sixth = approveDraft(s, "i6", P, WED + 99);
    assert.equal(sixth.result, "waits");
    if (sixth.result === "waits") assert.equal(sixth.opensAt?.slice(0, 10), "2027-01-04");
    assert.match(approvedWords(sixth), /2027-01-04/);
    assert.match(draftsText(s, WED), /limit reached \(5 of 5\), room again 2027-01-04/);
    assert.equal(approveDraft(s, "i6", P, Date.UTC(2027, 0, 4, 12)).result, "approved");
  });

  test("edited words lose the label and ask again; a revise does too", () => {
    const s = mkSql();
    offerDraft(s, "i1", spec("1"), "H-1", false);
    approveDraft(s, "i1", P, WED);
    assert.equal(offerDraft(s, "i1", spec("1", "two"), "H-1", false), "edited");
    assert.match(draftsText(s, WED), /1 waiting, 0 copied/);
    assert.equal(approveDraft(s, "i1", P, WED).result, "approved");
    assert.equal(unlabelDraft(s, "i1"), "unlabelled");
    assert.equal(unlabelDraft(s, "i1"), "none");
  });

  test("two taps at once count once", () => {
    const s = mkSql();
    offerDraft(s, "i1", spec("1"), "H-1", false);
    assert.equal(approveDraft(s, "i1", P, WED).result, "approved");
    assert.equal(approveDraft(s, "i1", P, WED).result, "already");
    assert.match(draftsText(s, WED), /1 copied this week, 4 of 5 left/);
  });

  test("private, unreadable, rejected and odd names", () => {
    const s = mkSql();
    assert.equal(offerDraft(s, "p", spec("p"), "H-P", true), "private");
    assert.equal(offerDraft(s, "x", null, "H-X", false), "unreadable");
    assert.equal(approveDraft(s, "p", P, WED).result, "none");
    assert.match(draftsText(s, WED), /No drafts on record/);
    offerDraft(s, "i1", spec("1"), "H-1", false);
    assert.equal(approveDraft(s, "i1", { name: "x, checked by y", person: true }, WED).result, "not-checked");
    assert.equal(approveDraft(s, "i1", { name: "", person: true }, WED).result, "not-checked");
    assert.equal(approveDraft(s, "i1", { name: "Zoë 🚀`@all", person: true }, WED).result, "approved");
    assert.equal(rejectDraft(s, "i1"), "rejected");
    assert.equal(rejectDraft(s, "nope"), "none");
  });

  test("a broken store never throws and is never read as empty", () => {
    const down: Sql = { exec: () => { throw new Error("down"); } };
    assert.equal(offerDraft(down, "i", spec("1"), "H", false), "failed");
    assert.equal(approveDraft(down, "i", P, WED).result, "failed");
    assert.equal(rejectDraft(down, "i"), "failed");
    assert.equal(unlabelDraft(down, "i"), "failed");
    assert.match(draftsText(down, WED), /Could not read the drafts/);
    assert.match(approvedWords({ result: "failed" }), /Could not read/);
    assert.equal(approveDraft(mkSql(), "i", P, Number.NaN).result, "none");
  });

  test("a clock exactly on Monday midnight (Central) starts a new week", () => {
    const s = mkSql();
    for (let i = 1; i <= PER_WEEK; i++) { offerDraft(s, `i${i}`, spec(String(i)), `H${i}`, false); approveDraft(s, `i${i}`, P, WED); }
    offerDraft(s, "z", spec("z"), "Hz", false);
    const mondayChicago = Date.UTC(2027, 0, 4, 6); // 00:00 CST
    assert.equal(approveDraft(s, "z", P, mondayChicago - 1).result, "waits");
    assert.equal(approveDraft(s, "z", P, mondayChicago).result, "approved");
  });
});

describe("review: a spec's approval is noted, and the copy is asked for", () => {
  test("nothing counts until someone copies, and the name is the one who approved", () => {
    const s = mkSql();
    for (let i = 1; i <= 7; i++) { offerDraft(s, `i${i}`, spec(String(i)), `H-AAAA0${i}`, false); assert.equal(checkedDraft(s, `i${i}`, P), "checked"); }
    assert.match(draftsText(s, WED), /7 waiting, 0 copied this week, 5 of 5 left/); assert.match(draftsText(s, WED), /checked by Connor\. Say "copy draft H-AAAA07"/);
    assert.match(copyDraft(s, "h-aaaa01", WED), /Automated by Spec writer, checked by Connor$/); assert.match(copyDraft(s, "H-AAAA01", WED), /Copied before/); assert.match(draftsText(s, WED), /1 copied this week/);
    for (let i = 2; i <= 5; i++) copyDraft(s, `H-AAAA0${i}`, WED); assert.match(copyDraft(s, "H-AAAA06", WED), /waits: room again on 2027-01-04/); assert.match(copyDraft(s, "H-AAAA06", Date.UTC(2027, 0, 4, 12)), /checked by Connor$/);
  });
  test("an agent, a nameless tap, new words, a reject and a stranger's id give no text", () => {
    const s = mkSql(); offerDraft(s, "i1", spec("1"), "H-AAAA01", false);
    assert.equal(checkedDraft(s, "i1", { name: "Grok", person: false }), "not a person"); assert.equal(checkedDraft(s, "i1", { name: " ", person: true }), "not a person"); assert.match(copyDraft(s, "H-AAAA01", WED), /Not checked yet/);
    checkedDraft(s, "i1", P); offerDraft(s, "i1", spec("1", "two"), "H-AAAA01", false); assert.match(copyDraft(s, "H-AAAA01", WED), /Not checked yet/);
    checkedDraft(s, "i1", P); unlabelDraft(s, "i1"); assert.match(copyDraft(s, "H-AAAA01", WED), /Not checked yet/); rejectDraft(s, "i1"); assert.match(copyDraft(s, "H-AAAA01", WED), /No draft on record/); assert.match(copyDraft(s, "H-ZZZZZZ", WED), /No draft on record/);
    const down: Sql = { exec: () => { throw new Error("down"); } }; assert.equal(checkedDraft(down, "i", P), "failed"); assert.match(copyDraft(down, "H-AAAA01", WED), /Could not read/);
  });
  test("only the exact words are the command", () => { assert.equal(copyDraftCommand("copy draft `H-7D6VKE`"), "H-7D6VKE"); for (const t of ["copy draft", "copy draft of the letter", "please copy draft H-7D6VKE and post it"]) assert.equal(copyDraftCommand(t), null, t); });
});
