// The Decide deck (runway 298 / 649P, item 30): every card and spec that waits for a person, one after another, with its real
// buttons. A tap casts the person's own vote on the same buttons Rowboat shows under the card, through Rowboat's own door, so
// every rule behind them still holds and the thread shows who decided. Swiping only moves between cards; it never decides.

import { el } from "./progress.js";
import { rich } from "./rich.js";
import { parseThreadLink, readable } from "./chat.js";
import { rowboatFetch } from "./session.js";
import { buzz, toast } from "./pwa.js";
import { backWord, choices } from "./later.js";
import { sendOnce, trackerOf, versionOf } from "./waiting.js";

export const UNDO_MS = 5000;

/** The live buttons for one item: the newest open poll that Harbor says belongs to it. */
export function livePoll(messages, ids, now = Date.now()) {
  return [...(messages ?? [])].reverse().find((m) => m?.poll && ids?.includes(m.id) && !m.deletedAt && !m.poll.endedAt && !(Date.parse(m.poll.expiresAt) <= now)) ?? null;
}
/** What the card says: its own message, or for a spec the text posted just before its buttons. */
export function cardText(item, messages, poll) {
  const all = messages ?? [], at = poll ? all.indexOf(poll) : -1;
  if (item.kind === "spec" && at > 0) return readable(all[at - 1].body);
  return readable(all.find((m) => m.id === item.message)?.body ?? "");
}
/** Building costs money and starts work, so it is the one orange button; the way out is quiet. */
export function toneOf(answer) { return /^(skip|drop)/i.test(answer) ? "quiet" : /^revise/i.test(answer) ? "plain" : "main"; }

/** `later(id, until)` tells the app what this person put off, so the list and the counts follow at once. */
export function createDeck({ api, apex, org, sheet, done, later = () => {}, waiting = null }) {
  const call = (path, init) => rowboatFetch({ api, apex }, path, init);
  const gone = new Set(); // decided here; the next Bridge read agrees or brings them back
  let pending = null;

  const undo = (p, line) => { gone.delete(p.item.id); done(); toast(line); };
  async function cast(p) {
    if (waiting) { // one key, kept on this phone until it is sent: no signal, a lost answer or a closed app can't make it twice or lose it
      const r = await sendOnce(waiting, { kind: "vote", thread: `${p.space}/${p.message}`, card: `${p.item.id}:${p.answer}`, cardVersion: p.version });
      if (r.state === "sent") return true;
      if (r.state === "waiting") { toast(`Waiting to send: ${p.item.title.slice(0, 40)}. It goes once, when the signal is back.`); return true; }
      if (r.changed) undo(p, "This card changed. Look again.");
      else undo(p, r.state === "refused" ? `Not sent: ${p.item.title.slice(0, 40)}. ${r.reason} It is back in the list.` : `Not kept: ${p.item.title.slice(0, 40)}. It is back in the list.`);
      return false;
    }
    const r = await call(`/v1/spaces/${encodeURIComponent(p.space)}/messages/${encodeURIComponent(p.message)}/poll/votes`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answerId: p.answer, action: "add", actingMode: "direct" }),
    }).catch(() => null);
    if (r?.ok) return true;
    undo(p, `Not sent: ${p.item.title.slice(0, 40)}. ${r ? "It may be closed already." : "No connection."} It is back in the list.`);
    return false;
  }
  // A vote that was waiting and then came back refused (a changed card): it is back in the list, and the person is told.
  waiting?.listen(({ item, outcome }) => {
    if (item.kind !== "vote" || (outcome !== "refused" && outcome !== "card changed")) return;
    gone.delete(trackerOf(item)); done(); toast(outcome === "card changed" ? "This card changed. Look again." : "A vote was not accepted. Open Waiting to send.");
  });
  /** Sends the decision that is waiting out its undo time. */
  function flush() { if (!pending) return; clearTimeout(pending.timer); const p = pending; pending = null; cast(p).then((ok) => { if (ok) done(); }); }
  addEventListener("pagehide", () => flush());
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });

  /** Put a card off for yourself, or bring it back (until = null). The list moves at once and moves back if Harbor didn't keep it. */
  async function put(item, until, back) {
    later(item.id, until); done();
    const r = await call("/api/v1/decide/later", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: item.id, until }) }).catch(() => null);
    if (r?.ok) return true;
    later(item.id, item.until ?? null); done(); back?.();
    // With a button, so it takes the place of the "Back tomorrow / Undo" line that is still up.
    toast(...(r?.status === 404 ? ["It isn't waiting any more.", { label: "OK", for: 5000, run() {} }] : ["Not saved. It is back in your list.", { label: "Try again", for: UNDO_MS, run: () => put(item, until, back) }])); return false;
  }
  function laterRow(item, next, back) {
    const box = el("div", "deck-later");
    if (item.until > Date.now()) {
      const b = el("button", "deck-btn plain", `Bring it back now (due ${backWord(item.until)})`); b.type = "button";
      b.addEventListener("click", async () => { b.disabled = true; if (await put(item, null)) { item.until = 0; b.textContent = "It is back in your list"; } else b.disabled = false; }); box.append(b); return box;
    }
    const open = el("button", "deck-btn quiet", "Later"), row = el("div", "deck-when"); open.type = "button"; open.setAttribute("aria-expanded", "false"); row.hidden = true;
    open.addEventListener("click", () => {
      row.hidden = !row.hidden; open.setAttribute("aria-expanded", String(!row.hidden));
      row.replaceChildren(...choices().map((c) => {
        const b = el("button", "deck-btn plain"); b.type = "button"; b.append(el("span", "", c.label), el("span", "deck-hint", c.hint));
        b.addEventListener("click", () => {
          flush(); buzz(10); put(item, c.until, back);
          toast(`Back ${backWord(c.until)}: ${item.title.slice(0, 44)}${item.title.length > 44 ? "…" : ""}`, { label: "Undo", for: UNDO_MS, run: () => { put(item, null); back(); } }); next();
        }); return b;
      }));
    });
    box.append(open, row); return box;
  }

  async function fill(box, item, next, back) {
    const t = parseThreadLink(item.link);
    const foot = el("div", "deck-foot"), text = el("div", "deck-text"); text.append(el("p", "hint", "Reading the thread…"));
    box.append(text, foot);
    const open = el("a", "deck-link", "Open the thread"); if (t) open.href = `#/chat/${t.space}/${t.root}`;
    const r = t && (await call(`/v1/spaces/${encodeURIComponent(t.space)}/threads/${encodeURIComponent(t.root)}?limit=200`).catch(() => null));
    const thread = r?.ok ? await r.json().catch(() => null) : null;
    if (!thread) { text.replaceChildren(el("p", "hint", r ? `Can't read this thread (HTTP ${r.status}).` : "Can't reach the thread. Check the connection.")); if (t) foot.append(open); return; }
    const all = [thread.root, ...(thread.messages ?? [])].filter(Boolean);
    let poll = livePoll(all, item.polls);
    const body = cardText(item, all, poll ?? all.findLast((m) => m?.poll && item.polls?.includes(m.id)) ?? null); // a spec's words sit just before its buttons, open or not
    text.replaceChildren(body ? rich(body) : el("p", "hint", "The card's text isn't in the last 200 messages. Open the thread to read it."));
    if (!poll) { // buttons run out after a few weeks: Harbor posts fresh ones in the same thread
      const wait = el("p", "hint", "Its buttons ran out. Getting new ones…"); wait.setAttribute("role", "status"); foot.append(wait);
      const got = await call("/api/v1/decide/buttons", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: item.id }) }).catch(() => null);
      const j = got?.ok ? await got.json().catch(() => null) : null; poll = j?.message?.poll?.answers?.length ? j.message : null;
      if (!poll) {
        wait.textContent = got?.status === 404 ? "This one isn't waiting any more." : got ? "Harbor couldn't bring its buttons back." : "No connection, so its buttons can't come back yet.";
        if (got?.status !== 404) { const again = el("button", "deck-btn plain", "Try again"); again.type = "button"; again.addEventListener("click", () => { text.remove(); foot.remove(); fill(box, item, next, back); }); foot.append(again); }
        foot.append(open); return;
      }
      wait.remove();
    }
    const mains = poll.poll.answers.filter((a) => toneOf(a.text) === "main").length;
    poll.poll.answers.forEach((a, i) => {
      const tone = toneOf(a.text), b = el("button", `deck-btn ${tone}${tone === "main" && mains === 1 ? " only" : ""}`, a.text); b.type = "button"; // with two ways to build, neither is pushed
      b.addEventListener("click", () => {
        flush();
        gone.add(item.id); buzz(12);
        pending = { item, space: t.space, message: poll.id, answer: a.id ?? i + 1, version: versionOf(item, poll.id), timer: setTimeout(() => flush(), UNDO_MS) };
        toast(`${a.text}: ${item.title.slice(0, 48)}${item.title.length > 48 ? "…" : ""}`, { label: "Undo", for: UNDO_MS, run: () => { if (pending?.item !== item) return; clearTimeout(pending.timer); pending = null; gone.delete(item.id); back(); done(); } });
        done(); next();
      });
      foot.append(b);
    });
    foot.append(laterRow(item, next, back), open);
  }

  return {
    /** Items still waiting, without the ones just decided here. */
    left: (list) => (list ?? []).filter((x) => !gone.has(x.id)),
    settle(list) { for (const id of [...gone]) if (!(list ?? []).some((x) => x.id === id)) gone.delete(id); },
    open(list, first = 0) {
      const items = (list ?? []).filter((x) => !gone.has(x.id) && x.link);
      if (!items.length) return false;
      const deck = el("div", "deck"), count = el("p", "deck-count"), pages = [];
      count.setAttribute("aria-live", "polite");
      const left = new Set(items.map((x) => x.id)), loaded = new Set();
      const show = (i) => { if (loaded.has(i) || !items[i]) return; loaded.add(i); fill(pages[i], items[i], () => { left.delete(items[i].id); const n = items.findIndex((x, k) => k > i && left.has(x.id)), at = n >= 0 ? n : items.findIndex((x) => left.has(x.id)); if (at < 0) return sheet.close(); go(at); }, () => { left.add(items[i].id); if (sheet.isOpen) go(i); }); };
      const go = (i, smooth = true) => { show(i); pages[i].scrollIntoView({ behavior: smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant", block: "nearest", inline: "start" }); say(i); };
      const say = (i) => { count.textContent = `${i + 1} of ${items.length}`; prev.disabled = i <= 0; next.disabled = i >= items.length - 1; };
      for (const x of items) {
        const p = el("section", "deck-card"), h = el("h3", "", x.title); p.setAttribute("aria-label", x.title);
        p.append(h, el("p", "hint", [x.kind === "spec" ? "Spec to approve" : `Card${x.priority ? `, ${x.priority}` : ""}`, x.lane && `${x.lane} lane`, x.shipped && `part built in ${x.shipped.repo} #${x.shipped.pr}`].filter(Boolean).join(" · ")));
        if (x.source) { const a = el("a", "deck-src", x.source.replace(/^https?:\/\/(www\.)?/, "").slice(0, 54)); a.href = x.source; a.target = "_blank"; a.rel = "noopener noreferrer"; p.append(a); }
        pages.push(p); deck.append(p);
      }
      let raf = 0;
      deck.addEventListener("scroll", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { const i = Math.round(deck.scrollLeft / Math.max(1, deck.clientWidth)); if (Math.abs(deck.scrollLeft - i * deck.clientWidth) < 4) { show(i); show(i + 1); } say(Math.min(items.length - 1, Math.max(0, i))); }); }, { passive: true });
      const box = el("div", "deck-box"), nav = el("div", "deck-nav");
      const step = (d, label, text) => { const b = el("button", "btn-ghost", text); b.type = "button"; b.setAttribute("aria-label", label); b.addEventListener("click", () => { const i = Math.round(deck.scrollLeft / Math.max(1, deck.clientWidth)) + d; if (pages[i]) go(i); }); return b; };
      const prev = step(-1, "Previous card", "Back"), next = step(1, "Next card", "Next");
      nav.append(prev, count, next); box.append(deck, nav);
      sheet.open("Decide", box, { wide: true, fit: true });
      go(Math.min(first, items.length - 1), false); show(first + 1);
      return true;
    },
  };
}
