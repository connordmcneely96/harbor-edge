// Harbor Bridge (634D): the home screen of the Harbor app, per Kurt's J.A.R.V.I.S. spec v2 (638A).
// Read-only. Every number comes from GET <org host>/api/v1/bridge, which answers signed-in members only; anything
// Harbor doesn't know shows "—", never a made-up value. Decisions stay in Rowboat threads (✅ ✏️ ✗).
// No inline script (the page's CSP forbids it) and no innerHTML with data: text goes in through textContent.

import { mintSession, readSession, rowboatFetch, SESSION_KEY } from "./session.js";
import { NOT_SAVED, WHO_KEY, ageWords, createOffline, greyOut, mayAct } from "./offline.js";
import { cardText, livePoll } from "./deck.js";
import { rich } from "./rich.js";
import { createPlayer } from "./listen.js";
import { createChat, chatHref, nativeHref, parseChatHash, parseSpaceHash, parseThreadLink } from "./chat.js";
import { createSpaces } from "./spaces.js";
import { createFiles, parseFilesHash } from "./files.js";
import { renderStation } from "./station.js";
import { createCatalog } from "./catalog.js";
import { createSprints } from "./sprints.js";
import { createAgents } from "./agents.js";
import { el as make, percent, renderProgress } from "./progress.js";
import { createSheet } from "./sheet.js";
import { openFind } from "./find.js";
import { startPwa, toast } from "./pwa.js";
import { createDeck } from "./deck.js";
import { awake, backWord } from "./later.js";
import { createCompose, sharedText } from "./compose.js";
import { askBeforeSignOut, createWaiting, createWaitingScreen } from "./waiting.js";
import { createPull, pullOf } from "./pull.js";
import { createSettings } from "./settings.js";
import { createScene, heroWords, needsYou, sceneState, tideView } from "./scene.js";

const CFG = (typeof window !== "undefined" && window.HARBOR) || {};
const $ = (id) => document.getElementById(id);
const STORE = "harbor-bridge-last";
const PROGRESS = "harbor-progress-last";
// Copies for reading with no signal (runway 310), kept in this browser's own database by person. Never throws: a broken or full database means the app works as before.
const offline = createOffline();
let waitingScreen = null;
const waiting = createWaiting({ api: CFG.api, apex: CFG.apex, changed: () => waitingScreen?.draw() });
let isOff = false;
const READ = { video: "video read", page: "page read", post: "post read", "note-only": "your note only", blocked: "could not be read" };

function set(id, text) { const el = $(id); if (el) { el.textContent = text; el.classList.remove("skel"); } }
function hhmm(d) { return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; }
function money(n) { return n == null ? "—" : `$${Number(n).toFixed(2)}`; }
function ago(ms) {
  if (!ms) return "";
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
}

/** Harbor's own schedule (src/intake.ts): daily intake 13:00 UTC, sprint proposal Mondays 01:00 UTC. */
export function nextEvents(now = new Date()) {
  const at = (days, h) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days, h)); return d; };
  let intake = at(0, 13); if (intake <= now) intake = at(1, 13);
  const toMon = (8 - now.getUTCDay()) % 7;
  let proposal = at(toMon, 1); if (proposal <= now) proposal = at(toMon + 7, 1);
  return [{ name: "Daily intake", at: intake }, { name: "Sprint proposal", at: proposal }].sort((a, b) => a.at - b.at);
}

function tick() {
  const now = new Date();
  const [first] = nextEvents(now);
  const days = Math.floor((first.at - now) / 86_400_000);
  set("next", `${first.name} ${days >= 1 ? `in ${days} days` : "at " + hhmm(first.at)}`);
}

/** One stroke icon, drawn like the tab bar's. */
function icon(d) {
  const ns = "http://www.w3.org/2000/svg", s = document.createElementNS(ns, "svg"), p = document.createElementNS(ns, "path");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); p.setAttribute("d", d); s.append(p); return s;
}
function row(list, { href, tag, tagClass, title, meta, chat, deck: item }) {
  const li = document.createElement("li");
  const el = document.createElement(href ? "a" : "div");
  el.className = "glass row";
  if (href) { el.href = href; if (/^https?:/.test(href)) { el.target = "_blank"; el.rel = "noopener"; } }
  const t = document.createElement("span"); t.className = `tag ${tagClass || ""}`; t.textContent = tag;
  const h = document.createElement("span"); h.className = "title"; h.textContent = title;
  const m = document.createElement("span"); m.className = "meta";
  for (const part of meta.filter(Boolean)) { const s = document.createElement("span"); s.textContent = part; m.append(s); }
  if (item) el.dataset.item = item;
  el.append(t, h, m); li.append(el);
  if (chat) { const c = document.createElement("a"); c.className = "row-chat"; c.href = chat; c.setAttribute("aria-label", `Open the thread: ${title}`); c.append(icon("M4 5h16v11H9l-5 4z")); li.append(c); }
  list.append(li);
}
function empty(list, text) { const li = document.createElement("li"); li.className = "empty"; li.textContent = text; list.append(li); }

/** Your apps: each opens in its own window, since each keeps its own sign-in. https addresses only. */
function renderApps(apps) {
  const nav = $("apps"); if (!nav) return;
  const ok = (Array.isArray(apps) ? apps : []).filter((a) => a?.name && /^https:\/\//.test(a.url || ""));
  nav.replaceChildren(...ok.map((a) => {
    const link = document.createElement("a");
    link.className = "app-link"; link.href = a.url; link.target = "_blank"; link.rel = "noopener";
    const name = document.createElement("b"); name.textContent = a.name;
    const what = document.createElement("span"); what.className = "app-what"; what.textContent = a.what || "";
    link.append(name, what, icon("M7 17L17 7M9 7h8v8"));
    return link;
  }));
  $("apps-wrap").hidden = !ok.length;
}

/** Runway 32: under the picture, the voyage closest to done and the newest flag (with its proof); every flag opens in the sheet. Never throws: the Bridge loads without it. */
function renderTide(d) {
  try {
    let box = $("tide-lines");
    if (!box) { box = document.createElement("div"); box.id = "tide-lines"; box.className = "tide-lines"; $("tide").after(box); }
    const v = tideView(d?.tide), rows = [];
    if (v.voyage) { const p = document.createElement("p"); p.textContent = v.voyage; rows.push(p); }
    if (v.flag) {
      const p = document.createElement("p"), a = document.createElement("a");
      a.href = v.flag.proof; a.target = "_blank"; a.rel = "noopener"; a.textContent = `⚑ ${v.flag.title}`; p.append(a);
      if (v.flags.length > 1) { const b = document.createElement("button"); b.type = "button"; b.className = "tide-all"; b.textContent = `All ${v.flags.length} flags`; b.addEventListener("click", () => openFlags(v.flags)); p.append(" ", b); }
      rows.push(p);
    } else if (v.calm) { const p = document.createElement("p"); p.textContent = "Calm water. Nothing new this week."; rows.push(p); }
    box.replaceChildren(...rows); box.hidden = !rows.length;
  } catch { $("tide-lines")?.setAttribute("hidden", ""); }
}
function openFlags(list) {
  const ul = document.createElement("ul"); ul.className = "tide-flags";
  for (const f of list) { const li = document.createElement("li"), a = document.createElement("a"); a.href = f.proof; a.target = "_blank"; a.rel = "noopener"; a.textContent = f.title; li.append(a); ul.append(li); }
  sheet?.open("Flags", ul, { fit: true });
}

const KIND = { card: "Card", spec: "Spec", "pull request": "Pull request", "held message": "Held", question: "Question", "expired sign-in": "Sign-in" };
/**
 * Runway 181: the one list of what waits for this person, as the Bridge, the tab badge and the hero all count it.
 * ok:false = Harbor could not read the list (never "nothing"); atLeast = some source could not be read.
 * What this person put off (`later`) stays out until it is due; `left` drops what was just decided here.
 */
export function waitingView(d, now = Date.now(), left = (x) => x) {
  const w = d?.waiting;
  if (!w || typeof w !== "object" || !Array.isArray(w.items)) return { ok: false, legacy: d?.waiting === undefined, lines: [], n: 0, hidden: 0, atLeast: false, unreadable: [], notOnRecord: [] };
  const later = d.later && typeof d.later === "object" ? d.later : {};
  const lines = left(w.items.filter((x) => x && !(Object.hasOwn(later, x.id) && later[x.id] > now)));
  const unreadable = Array.isArray(w.unreadable) ? w.unreadable : [];
  return { ok: true, legacy: false, lines, n: lines.length, hidden: Number.isInteger(w.hidden) && w.hidden > 0 ? w.hidden : 0, atLeast: unreadable.length > 0, unreadable, notOnRecord: Array.isArray(w.notOnRecord) ? w.notOnRecord : [] };
}
export const waitingWord = (v) => (v.ok ? `${v.atLeast ? "at least " : ""}${v.n}` : "could not read");
const queueView = (d) => waitingView(d, Date.now(), (l) => (deck ? deck.left(l) : l));
const waitHref = (x) => (/^https:/.test(x.link || "") ? x.link : x.link && (x.kind === "card" || x.kind === "spec") ? nativeHref(x.link) : null);

let scene = null, progress = null, allDecide = false, shown = {};
/** The top of the Bridge: what needs you, in words, and the harbor drawn from the same numbers. */
function renderHero(raw) {
  let d = awake(raw); // without what this person put off
  const kept = deck ? (d.decide?.length ?? 0) - deck.left(d.decide).length : 0; // just decided here, still on its way
  if (kept && d.queue) d = { ...d, queue: { ...d.queue, cards: Math.max(0, d.queue.cards - kept) } };
  let w = heroWords(d);
  const v = queueView(raw);
  if (v.ok && (v.n || v.atLeast)) {
    const kinds = Object.entries(v.lines.reduce((m, x) => ({ ...m, [x.kind]: (m[x.kind] || 0) + 1 }), {})).map(([k, c]) => `${c} ${(KIND[k] || k).toLowerCase()}${c === 1 ? "" : "s"}`);
    w = { ...w, head: `${v.atLeast ? `At least ${v.n}` : v.n} ${v.n === 1 && !v.atLeast ? "needs" : "need"} you`, sub: v.atLeast ? `Could not read: ${v.unreadable.join(", ")}.${kinds.length ? ` Found: ${kinds.join(", ")}.` : ""}` : `${kinds.join(", ")}.${v.hidden ? ` ${v.hidden} more in a private Space.` : ""}` };
  } else if (v.ok && v.hidden) w = { ...w, head: `${v.hidden} ${v.hidden === 1 ? "waits" : "wait"} in a private Space`, sub: "Nothing else needs you. Open the Space to see it." };
  else if (!v.ok && !v.legacy) w = { ...w, head: "Can’t see the list", sub: "Harbor couldn’t read what is waiting. That is not the same as nothing waiting." };
  set("hero-line", w.head); set("hero-sub", w.sub);
  const go = $("hero-go"); go.hidden = !w.go; if (w.go) { go.textContent = w.go.label; go.dataset.to = w.go.to; }
  renderTide(d);
  const s = sceneState(d, progress), t = $("tide");
  scene?.set(s);
  t.hidden = s.tide == null;
  if (s.tide != null) t.textContent = `High water: ${percent(progress.groups.find((g) => g.key === "harbor"))} of the Harbor MVP built${s.boats ? `. ${s.boats === 1 ? "One boat" : `${s.boats} boats`} out: ${s.boats === 1 ? "a build" : "builds"} under way` : ""}`;
}

const safeAgentHref = (u) => {
  if (typeof u !== "string") return null;
  const s = u.trim();
  if (!s) return null;
  if (/^https:\/\/[^\s<>"']+$/.test(s)) return s;
  if (/^\/[^\s<>"']*\/s\/[^\s<>"']+\/t\/[^\s<>"']+$/.test(s)) return nativeHref(s);
  if (/^#\/chat\/[^\s<>"']+$/.test(s)) return s;
  return null;
};

/** Bridge needs-you rows for every open agent job: waiting (⏸) first, working (🛠) below, max 10 + "and N more". */
export function agentRows(d) {
  if (!d) return [];
  if (d.enginesError || d.engines === null || (d.engines !== undefined && !Array.isArray(d.engines))) {
    return [{ kind: "error", glyph: "", tag: "Agents", tagClass: "fail", title: "Agents: could not read", href: null }];
  }
  const raw = Array.isArray(d.engines) ? d.engines : [];
  if (!raw.length) return [];
  const waiting = [];
  const working = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const isWait = e.state === "waiting" || e.glyph === "⏸";
    const isWork = e.state === "working" || e.glyph === "🛠";
    if (!isWait && !isWork) continue;
    const href = safeAgentHref(e.thread) || safeAgentHref(e.link) || safeAgentHref(e.issueUrl) || null;
    const item = {
      kind: isWait ? "waiting" : "working",
      glyph: isWait ? "⏸" : "🛠",
      tag: isWait ? "⏸" : "🛠",
      tagClass: isWait ? "blocked" : "",
      title: typeof e.text === "string" && e.text.trim() ? e.text.trim() : isWait ? "Agent waits for you: No question written" : "Agent is building",
      href,
    };
    if (isWait) waiting.push(item);
    else working.push(item);
  }
  const rows = [...waiting, ...working].slice(0, 10);
  const more = Number.isInteger(d.enginesMore) && d.enginesMore > 0 ? d.enginesMore : Math.max(0, waiting.length + working.length - 10);
  if (more > 0) rows.push({ kind: "more", glyph: "", tag: "", tagClass: "", title: `and ${more} more`, href: null });
  return rows;
}

let bridge = null; // the last Bridge answer, for Find
export function render(d, { stale = false, updating = false } = {}) {
  bridge = d; shown = { stale, updating };
  for (const id of ["online", "b-online"]) {
    const online = $(id); if (!online) continue;
    online.className = `online ${updating ? "" : stale ? "off" : "on"}`;
    online.querySelector("span").textContent = updating ? "Updating" : stale ? "Offline" : d.paused ? "Paused" : "Online";
  }

  renderHero(d);
  const live = /^🟢/.test(d.deploy?.line || "");
  const notLive = /^📌/.test(d.deploy?.line || "") ? ((d.deploy.line.split(": ")[1] || "").split(". Run")[0].split(" · ").length) : 0;
  set("m-deploy", d.deploy?.at ? `${hhmm(new Date(d.deploy.at))}${live ? ", all live" : notLive ? `, ${notLive} merged since` : ""}` : "—");
  const eng = d.lanes?.engine, ui = d.lanes?.ui;
  set("m-spend", d.spend ? `${money(d.spend.usd)} of ${money(d.spend.cap)}` : "—");
  $("m-spend-bar").style.width = d.spend?.cap ? `${Math.min(100, (100 * d.spend.usd) / d.spend.cap).toFixed(0)}%` : "0";
  set("m-review", d.review?.open == null ? "—" : `${d.review.open} open, ${d.review.mergedToday} merged today`); // null = Harbor can't see open PRs (8 Nov)

  renderApps(d.apps);

  const toDecide = needsYou(d).decide;
  const b = d.building || [];

  set("g-queue", d.queue ? d.queue.queued ? `${d.queue.queued} waiting for a builder` : "None" : "—");
  set("g-lanes", d.lanes ? `${eng ?? "?"} of ${d.lanes.limit} on engine, ${ui ?? "?"} of ${d.lanes.limit} on screens` : "—");
  set("g-alerts", d.paused ? "Paused" : d.alerts?.channels?.length ? d.alerts.channels.join(" and ") : "Off");

  const dl = $("decide-rows"); dl.replaceChildren();
  deck?.settle(d.decide);
  const mine = awake(d);
  const v = queueView(d);
  if (v.ok || !v.legacy) {
    if (!v.ok) empty(dl, "Could not read what waits for you. That is not the same as nothing waiting.");
    if (v.unreadable.length) empty(dl, `Could not read: ${v.unreadable.join(", ")}. The count is ${waitingWord(v)}.`);
    if (v.notOnRecord.length) empty(dl, `Not on record: ${v.notOnRecord.join(", ")}.`);
    if (v.hidden) empty(dl, `${v.hidden} more ${v.hidden === 1 ? "waits" : "wait"} in a private Space. Open that Space to see it.`);
    for (const x of v.lines) {
      const mine = x.kind === "card" || x.kind === "spec", old = mine ? (d.decide || []).find((y) => y.id === x.id) : null; // what the row said before 181 stays
      row(dl, { href: waitHref(x), deck: mine ? x.id : undefined, chat: mine ? chatHref(x.link) : undefined, tag: x.kind === "card" && old?.priority ? old.priority : KIND[x.kind] || "Item", tagClass: x.kind === "spec" ? "spec" : x.kind === "card" ? old?.priority || "" : "blocked", title: x.what,
        meta: [old?.id, old?.lane ? `${old.lane} lane` : "", old?.session || "", old?.shipped ? `part built in ${old.shipped.repo} #${old.shipped.pr}` : READ[old?.read] || "", (d.back ?? []).includes(x.id) ? "" : waitedLine(x.createdAt), `Placed here: ${x.placedBy}`, `Why you: ${x.why}`, `A yes: ${x.yesDoes}`, `Undo: ${x.howToUndo}`, x.sources?.length > 1 ? `Seen by ${x.sources.length} sources` : "", (d.back ?? []).includes(x.id) ? "back from later" : ""] });
    }
  } else for (const x of deck ? deck.left(mine.decide) : mine.decide || []) {
    // 8 Nov: work that already merged is flagged so it can be skipped; every row says how long it has waited.
    row(dl, {
      href: nativeHref(x.link),
      deck: x.id,
      chat: chatHref(x.link),
      // Earlier work from the same link is shown as context, not as a reason to skip (Connor, 8 Nov: keep the Postman card).
      tag: x.kind === "spec" ? "Spec" : x.priority || "Card",
      tagClass: x.kind === "spec" ? "spec" : x.priority,
      title: x.title || "(untitled)",
      meta: [x.id, x.lane ? `${x.lane} lane` : "", x.session || "", x.shipped ? `part built in ${x.shipped.repo} #${x.shipped.pr}` : READ[x.read] || "", (d.back ?? []).includes(x.id) ? "back from later" : waitedLine(x.since)],
    });
  }
  for (const a of agentRows(d)) {
    if (a.kind === "more" || a.kind === "error") empty(dl, a.title);
    else row(dl, { href: a.href, tag: a.tag, tagClass: a.tagClass, title: a.title, meta: [] });
  }
  if (!dl.children.length && v.ok) empty(dl, mine.put?.length ? "Nothing else waiting on you." : "Queue clear. Nothing waiting on you.");
  const later = deck ? deck.left(mine.put) : [], ll = $("later-rows"); ll.replaceChildren(); $("later-wrap").hidden = !later.length; $("later-n").textContent = String(later.length);
  for (const x of later) row(ll, { href: nativeHref(x.link), deck: x.id, tag: x.kind === "spec" ? "Spec" : x.priority || "Card", tagClass: x.kind === "spec" ? "spec" : x.priority, title: x.title || "(untitled)", meta: [`Back ${backWord(x.until)}`] });

  const KEEP = 4, extra = dl.children.length - KEEP, more = $("decide-more");
  more.hidden = extra <= 0; more.textContent = allDecide ? "Show fewer" : `Show all ${dl.children.length}`;
  [...dl.children].forEach((li, i) => { li.hidden = !allDecide && i >= KEEP && extra > 0; });

  const bl = $("building-rows"); bl.replaceChildren();
  for (const x of b) {
    row(bl, { href: x.failed ? x.failed.job || x.issue : x.blocked ? x.issue || buildHref(x) : buildHref(x), tag: x.failed ? "Failed" : x.blocked ? "Needs you" : x.pull ? "In review" : "Building", tagClass: x.failed ? "fail" : x.blocked ? "blocked" : x.pull ? "open" : "", title: x.title, meta: [x.id, x.lane ? `${x.lane} lane` : "", x.failed ? failLine(x.failed) : x.blocked ? blockedLine(x.blocked) : ""], chat: chatHref(x.link) });
  }
  if (!bl.children.length) empty(bl, d.queue?.queued ? `Nothing building. ${d.queue.queued} queued for a lane.` : "Nothing building.");
  const pl = $("pull-rows"); pl.replaceChildren();
  for (const p of d.pulls || []) row(pl, { href: p.url, tag: p.state[0].toUpperCase() + p.state.slice(1), tagClass: p.state, title: `${p.repo} #${p.pr}`, meta: [ago(p.at)] });
  if (!pl.children.length) empty(pl, "No pull requests yet.");

  const sl = $("spend-rows"); sl.replaceChildren();
  for (const [agent, s] of Object.entries(d.spend?.perAgent || {})) {
    row(sl, { tag: `${Math.round(s.cap ? (100 * s.usd) / s.cap : 0)}%`, title: agent, meta: [`${money(s.usd)} of ${money(s.cap)}`, `${s.calls} calls`] });
  }
  if (!sl.children.length) empty(sl, "No AI spend recorded this week.");
  set("deploy-line", live ? "" : d.deploy?.line || ""); // the Status list already says it is all live
  set("github-line", d.github?.line || "");
  set("sprints-line", d.sprints?.line || "");
  set("asof", `${updating ? "Updating · " : stale ? "Offline · " : ""}as of ${hhmm(new Date(d.at))}${d.you ? ` · ${d.you}` : ""}`);
  $("app").setAttribute("aria-busy", "false");
  renderBuilds(d, { stale });
  const wv = queueView(d), tab = $("bridge-badge"); // the Builds tab keeps its own badge
  if (wv.ok && tab) { // one count: the tab, the hero and the list all read waitingView
    tab.hidden = !wv.n && !wv.atLeast && !wv.hidden; tab.textContent = `${wv.n + wv.hidden}${wv.atLeast ? "+" : ""}`;
    tab.setAttribute("aria-label", `${wv.atLeast ? "at least " : ""}${wv.n + wv.hidden} waiting for you`);
  }
  if (!stale) navigator.setAppBadge?.(wv.ok ? wv.n + wv.hidden : toDecide).catch(() => {}); // the app icon, where the system shows a count
}

// ── Builds (638R): pre-approved work as a board. On a phone the columns swipe; the stage chips follow. ────────
export const COLS = ["onDeck", "building", "review", "shipped"];
const CHECK = { success: "✓ checks", failure: "✗ checks", pending: "● checks" };
const SEEN = "harbor-builds-seen";

/** Where a build card opens: its PR once there is one, else its issue, else its thread in Rowboat. */
export function buildHref(x) {
  if (x.pull?.url) return x.pull.url;
  if (x.issue) return x.issue;
  return nativeHref(x.link);
}

/** The meta line on a build card. Only what Harbor knows; nothing invented. */
export function buildMeta(x, col) {
  const repo = (x.repo || "").split("/").pop();
  const stage = x.stage && typeof x.stage === "object"
    ? (typeof x.stage.label === "string" && x.stage.label.trim() ? x.stage : { kind: "unknown", label: "stage unknown" })
    : null;
  const clip = (s) => {
    let out = "";
    for (const ch of s) { if (out.length + ch.length > 200) break; out += ch; }
    return out.trimEnd();
  };
  const bkText = (bk) => (bk.private
    ? "builder stopped: blocked · open its Space"
    : "question" in bk
      ? (typeof bk.question === "string" && bk.question.trim() ? clip(bk.question.trim()) : "No question written")
      : blockedLine(bk));
  return [
    x.id,
    x.lane ? `${x.lane} lane` : "",
    repo,
    x.pull ? `PR #${x.pull.pr}` : "",
    col === "review" && stage ? stage.label : "",
    col === "review" && stage?.kind === "blocked" ? bkText(stage.private ? stage : { ...stage, question: stage.question ?? null }) : "",
    (col === "review" || col === "shipped") && stage?.kind === "done" && stage.mergedBy ? `merged by ${stage.mergedBy}` : "",
    col === "review" && x.pull?.checks ? CHECK[x.pull.checks] || x.pull.checks : "",
    col === "onDeck" ? (x.waiting === "lane" ? "waiting for a lane" : "dispatching") : "",
    col === "building" && x.failed ? failLine(x.failed) : "",
    col === "building" && !x.failed && x.blocked ? bkText(x.blocked) : "",
    col === "shipped" && x.pull?.at ? `merged ${ago(x.pull.at)}` : "",
  ];
}

/** "builder errored after 0s · check API credit", or a plain "builder errored". Tap opens the job log. */
export function failLine(f) {
  if (!f) return "";
  return f.after && /^\d+s$/.test(f.after) && parseInt(f.after, 10) < 10 ? `builder errored after ${f.after} · check API credit` : `builder errored${f.after ? ` after ${f.after}` : ""} · tap for the log`;
}

/** "waiting 2d" for a Decide row; "" when unknown or under an hour. */
export function waitedLine(since, now = Date.now()) {
  if (!since) return "";
  const h = Math.floor((now - since) / 3_600_000);
  if (h < 1) return "";
  return h < 48 ? `waiting ${h}h` : `waiting ${Math.floor(h / 24)}d`;
}

/** Why a build stopped and waits for a person (8 Nov). Tap opens the issue with the builder's note. */
export function blockedLine(bk) {
  if (!bk) return "";
  if (bk.reason === "no_pr") return "builder finished, no PR · tap for its note";
  if (bk.reason === "budget_exhausted") return "builder used its budget · tap for its note";
  return "builder stopped: blocked · tap for its note";
}

/** "+2 since you last looked", from this browser's last count. Never negative; first visit says nothing. */
export function newSince(now, seen) {
  if (seen == null || !(now > seen)) return "";
  return `+${now - seen} since you last looked`;
}

function renderBuilds(d, { stale = false } = {}) {
  if (!$("builds")) return;
  const b = d.builds;
  const empties = {
    onDeck: "Nothing on deck. ✅ a card in #team to line one up.",
    building: "No agent is building right now.",
    review: "No PRs waiting on review.",
    shipped: "Nothing merged this week yet. The first one lights an anchor.",
  };
  for (const col of COLS) {
    const list = $(`r-${col}`); list.replaceChildren();
    const items = b?.[col] || [];
    set(`c-${col}`, b ? String(items.length) : "—");
    for (const x of items) {
      const f = col === "building" && x.failed;
      const bk = col === "building" && !f && x.blocked;
      const st = col === "review" && x.stage && typeof x.stage === "object"
        ? (typeof x.stage.label === "string" && x.stage.label.trim() ? x.stage : { kind: "unknown", label: "stage unknown" })
        : null;
      const stClass = st ? ({ working: "closed", watching: "open", ready: "merged", blocked: "blocked", done: "merged", unknown: "closed" }[st.kind] ?? "closed") : "";
      row(list, { href: f ? x.failed.job || x.issue || buildHref(x) : bk ? x.issue || buildHref(x) : buildHref(x), tag: f ? "Failed" : bk ? "Needs you" : st ? st.label : x.priority || "Card", tagClass: f ? "fail" : bk ? "blocked" : st ? stClass : col === "shipped" ? "merged" : x.priority, title: x.title || "(untitled)", meta: buildMeta(x, col), chat: chatHref(x.link) });
      list.lastElementChild.firstElementChild.classList.add(`s-${col}`);
    }
    // Without PR access Harbor can't see open PRs: say so instead of a cheerful "nothing waiting" (8 Nov).
    const blindReview = col === "review" && d.review && d.review.open == null;
    if (!items.length) empty(list, !b ? "Update Harbor (Deploy Harbor → harbor) to see this column." : blindReview ? "Can't see open PRs yet. Harbor's GitHub token needs Pull requests: Read." : empties[col]);
  }
  const week = b ? b.shippedWeek : null;
  set("b-week", week == null ? "—" : String(week));
  const anchors = $("b-anchors"); anchors.replaceChildren();
  for (let i = 0; i < Math.min(week || 0, 10); i++) { const li = document.createElement("li"); li.append(icon("M12 8v12M5 13c0 4 3 7 7 7s7-3 7-7M9 11h6M12 8a2.2 2.2 0 1 0 0-4.4A2.2 2.2 0 0 0 12 8")); anchors.append(li); }
  let seen = null;
  try { const v = localStorage.getItem(SEEN); seen = v == null ? null : Number(v); } catch { /* storage off */ }
  const fresh = week == null || stale ? "" : newSince(week, seen);
  set("b-new", fresh || (week ? "Nice work, crew." : " "));
  $("b-week").classList.toggle("pop", !!fresh && !$("builds").hidden);
  const badge = $("tab-badge");
  const review = b?.review?.length || 0, failed = b?.failed || 0, blocked = b?.blocked || 0;
  if (badge) {
    badge.hidden = !review && !failed && !blocked;
    badge.textContent = failed ? `!${failed}` : blocked ? `!${blocked}` : review ? String(review) : "";
    badge.classList.toggle("fail", !!failed);
    badge.setAttribute("aria-label", failed ? `${failed} build${failed === 1 ? "" : "s"} failed` : blocked ? `${blocked} build${blocked === 1 ? "" : "s"} need you` : `${review} in review`);
  }
  const alertRow = $("b-alert");
  if (alertRow) {
    const lines = [
      failed ? `${failed} build${failed === 1 ? "" : "s"} failed. Tap a red card for the log; comment @claude on its issue to retry.` : "",
      blocked ? `${blocked} build${blocked === 1 ? "" : "s"} stopped and need${blocked === 1 ? "s" : ""} you. Tap the amber card, read the builder's note, then comment @claude to retry or close the issue.` : "",
      d.github?.line || "",
    ].filter(Boolean);
    alertRow.hidden = !lines.length;
    alertRow.textContent = lines.join(" ");
    alertRow.classList.toggle("warn", !failed && !!lines.length);
  }
  if (!$("builds").hidden && week != null && !stale) { try { localStorage.setItem(SEEN, String(week)); } catch { /* fine */ } }
  set("b-asof", $("asof")?.textContent || "");
  $("builds").setAttribute("aria-busy", "false");
  renderStation(d, { stale });
}

function wireBoard() {
  const board = $("board"), chips = [...document.querySelectorAll("#stages button")];
  const mark = (col) => { for (const c of chips) { if (c.dataset.col === col) c.setAttribute("aria-current", "true"); else c.removeAttribute("aria-current"); } };
  for (const c of chips) c.addEventListener("click", () => {
    const col = $(`col-${c.dataset.col}`);
    mark(c.dataset.col);
    board.scrollTo({ left: col.offsetLeft - board.offsetLeft, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    if (getComputedStyle(board).overflowX === "visible") col.scrollIntoView({ block: "start" });
  });
  let t = 0;
  board.addEventListener("scroll", () => {
    cancelAnimationFrame(t);
    t = requestAnimationFrame(() => {
      const x = board.scrollLeft + board.clientWidth / 2;
      const hit = COLS.find((col) => { const el = $(`col-${col}`); const l = el.offsetLeft - board.offsetLeft; return x >= l && x < l + el.offsetWidth; });
      if (hit) mark(hit);
    });
  }, { passive: true });
}

// ── Harbor shell (638O): Bridge is native; the other tabs show Rowboat's own screens in the frame. ──────────
export const TABS = ["bridge", "builds", "spaces", "activity", "agents", "browse"];
const NATIVE = { bridge: "app", builds: "builds", chat: "chat", files: "files", catalog: "catalog", sprints: "sprints", agents: "agents", spaces: "spaces", activity: "activity" };
let spaces = null, agents = null, chat = null, files = null, catalog = null, sprints = null, lastChat = null, sheet = null, deck = null, compose = null, player = null, catchListen = null;

/** "#/activity" → { tab, path }. Only paths inside this org are ever framed; anything else falls back to the Bridge. */
export function resolveRoute(hash, org) {
  const h = (hash || "").replace(/^#/, "");
  const base = `/${org}`;
  const tabPath = { browse: `${base}/browse` };
  const m = h.match(/^\/r(\/.*)$/);
  if (m && org) {
    const path = m[1];
    const safe = (path === base || path.startsWith(`${base}/`)) && !path.includes("//") && !/[\s<>"']/.test(path);
    const bare = path.split("?")[0];
    if (safe) return { tab: /\/(activity|agents|browse)$/.test(bare) ? bare.split("/").pop() : "spaces", path };
    return { tab: "bridge", path: null };
  }
  const tab = h.replace(/^\//, "") || "bridge";
  if (["builds", "agents", "spaces", "activity"].includes(tab)) return { tab, path: null }; // Rowboat's own pages are #/r/<org>/…
  if (tab !== "bridge" && TABS.includes(tab) && org) return { tab, path: tabPath[tab] };
  return { tab: "bridge", path: null };
}

/** Which way a screen change should move: deeper or to the right is forward. Same place: none. */
export function direction(from, to) {
  const at = (h) => { const p = (h || "#/bridge").replace(/^#\/?/, "").split("/")[0] || "bridge"; return { bridge: 0, builds: 10, sprints: 11, chat: 23, files: 24, spaces: 20, r: 22, space: 21, browse: 22, activity: 30, agents: 40, catalog: 41 }[p] ?? 0; };
  return from === to ? null : at(to) === at(from) ? null : at(to) > at(from) ? "forward" : "back";
}

let here = null, came = null; const scrolls = new Map();
/** Changes screen with a short slide where the browser can (view transitions), at once where it can't or motion is off. */
function go() {
  if (here !== null && location.hash && !location.hash.startsWith("#/")) return; // a jump inside the page, not a screen
  const to = location.hash || "#/bridge", way = here === null ? null : direction(here, to);
  if (here !== null) scrolls.set(here, scrollY);
  if (here !== null && here !== to && !/^#\/(chat|files|r)\//.test(here)) came = here; // where a thread's Back goes
  here = to; sheet?.close();
  const swap = () => { route(); if (!/^#\/(chat|space|files)\//.test(to)) scrollTo(0, scrolls.get(to) ?? 0); };
  if (!way || !document.startViewTransition || document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches) return swap();
  document.documentElement.dataset.way = way;
  document.startViewTransition(swap).finished.catch(() => {}).finally(() => { delete document.documentElement.dataset.way; });
}

function route() {
  player?.stop(); // leaving the screen stops the voice
  const thread = parseChatHash(location.hash) ?? parseSpaceHash(location.hash);
  const filesView = !thread ? parseFilesHash(location.hash) : null;
  const catalogView = !thread && !filesView && location.hash === "#/catalog";
  const sprintsView = !thread && !filesView && location.hash === "#/sprints";
  const { tab, path } = sprintsView ? { tab: "sprints", path: null } : thread ? { tab: "chat", path: null } : filesView ? { tab: "files", path: null } : catalogView ? { tab: "catalog", path: null } : resolveRoute(location.hash, CFG.org);
  if (thread) lastChat = thread;
  if (chat) { if (thread) { scrollTo(0, 0); chat.open(thread, !thread.root ? "#/spaces" : came ?? `#/space/${thread.space}`); } else chat.close(); }
  if (files) {
    if (filesView) {
      scrollTo(0, 0);
      const back = lastChat && lastChat.space === filesView.space ? lastChat.root ? `#/chat/${lastChat.space}/${lastChat.root}` : `#/space/${lastChat.space}` : "#/spaces";
      files.open(filesView.space, back);
    } else files.close();
  }
  if (catalog) { if (catalogView) { catalog.open(); } else catalog.close(); }
  if (sprints) { if (sprintsView) { sprints.open(); } else sprints.close(); }
  const own = NATIVE[tab] && !path; // a Rowboat page can share a tab with a screen of ours
  if (agents) { if (tab === "agents" && own) agents.open(); else agents.close(); }
  if (spaces) { if (own && (tab === "spaces" || tab === "activity")) spaces.open(tab); else spaces.close(); }
  const lit = tab === "chat" || tab === "files" || tab === "browse" ? "spaces" : tab === "catalog" ? "agents" : tab === "sprints" ? "builds" : tab; // opened from Agents and Builds: no tabs of their own
  for (const a of document.querySelectorAll(".tabs a")) { if (a.dataset.tab === lit) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); }
  const frame = $("frame");
  for (const [t, id] of Object.entries(NATIVE)) $(id).hidden = t !== tab || !own;
  if (own) { frame.hidden = true; if (tab === "bridge" || tab === "builds") load(); return; }
  if (frame.dataset.path !== path) { $("loadbar").hidden = false; frame.src = path; frame.dataset.path = path; }
  frame.hidden = false;
}

/** Phones (638P): Rowboat's sidebar starts tucked away so the conversation gets the width. Only until someone pins it. */
export function tuckRailOnPhone(width, storage) {
  try {
    if (width >= 700 || storage.getItem("spaces:railOpen") != null) return false;
    storage.setItem("spaces:railOpen", "0");
    return true;
  } catch { return false; }
}

/** Tapping the tab you're already on goes back to its start: top of a native screen, the tab's own page in the frame. */
function retap(e) {
  const a = e.target.closest(".tabs a");
  if (!a || a.getAttribute("aria-current") !== "page" || location.hash === "#/catalog" || location.hash === "#/sprints") return;
  e.preventDefault();
  const tab = a.dataset.tab;
  // in a thread, or on a Rowboat page
  if (NATIVE[tab] && location.hash && location.hash !== `#/${tab}`) { location.hash = `#/${tab}`; return; }
  if (NATIVE[tab]) { scrollTo({ top: 0, behavior: "smooth" }); if (tab === "builds") $("board").scrollTo({ left: 0, behavior: "smooth" }); return; }
  const frame = $("frame"); const { path } = resolveRoute(`#/${tab}`, CFG.org);
  if (path) { $("loadbar").hidden = false; frame.src = path; frame.dataset.path = path; }
}

/** Opens with the last numbers this browser saw, marked as updating, so the first screen is never blank. */
function showLast() {
  try {
    let d = JSON.parse(localStorage.getItem(STORE) || "null"); const p = JSON.parse(localStorage.getItem(PROGRESS) || "null"), who = localStorage.getItem(WHO_KEY);
    if (d?.youId && who && d.youId !== who) d = null; // a copy made for another person is never shown
    if (Array.isArray(p?.groups)) progress = p;
    if (d) render(d, { stale: true, updating: true });
    if (Array.isArray(p?.groups)) renderProgress(p, { card: $("progress-card"), line: $("progress-line") });
  } catch { /* nothing kept, or an old shape: the live read fills the page */ }
}

/** The progress graphs (294): their own small read, so a slow GitHub never holds up the Bridge. Last good copy when offline. */
let progressAt = 0;
async function loadProgress() {
  if (!CFG.api || Date.now() - progressAt < 60_000) return;
  progressAt = Date.now();
  const show = (p, stale) => { progress = p; if (bridge) renderHero(bridge); renderProgress(p, { card: $("progress-card"), line: $("progress-line"), stale }); };
  try {
    const res = await fetch(`${CFG.api}/api/v1/sprints/progress`, { credentials: "include", headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const p = await res.json();
    if (!Array.isArray(p.groups)) throw new Error("not a progress answer");
    try { localStorage.setItem(PROGRESS, JSON.stringify(p)); } catch { /* storage off: fine */ }
    show(p, false);
  } catch {
    progressAt = 0; // try again on the next refresh
    let last = null;
    try { last = JSON.parse(localStorage.getItem(PROGRESS) || "null"); } catch { /* none */ }
    show(last, !!last);
  }
}

/** The sign-in has ended: what this browser kept of the team's work goes, and nothing of it stays readable behind the sign-in box. */
async function signedOut() {
  document.body.classList.add("signed-out"); // hidden at once, whatever the database does
  await Promise.race([offline.leave(), new Promise((r) => setTimeout(r, 2000))]); // nothing of this person is left before the sign-in box shows; a stuck database can't hold the screen
  for (const k of [STORE, PROGRESS]) try { localStorage.removeItem(k); } catch { /* storage off: nothing was kept */ }
  document.body.classList.add("signed-out");
}

/** No signal: say so, grey what needs a connection (each with its one line), and say how old the copy is. */
function setOffline(v) {
  isOff = v; document.body.classList.toggle("offline", v); greyOut(document, v);
  const note = $("offline-note"); if (!note) return;
  note.hidden = !v;
  if (v) note.textContent = bridge?.at ? `No signal. Showing what this phone saved. Saved ${ageWords(Number(bridge.at), Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone)}.` : `No signal. ${NOT_SAVED}.`;
}

/** After a good read: keep every card that waits for this person, with its text, and the spec's words. At most every ten minutes. */
let keptAt = 0;
async function keepWaiting(d) {
  if (!offline.working || !offline.person || Date.now() - keptAt < 600_000) return;
  keptAt = Date.now();
  const entries = [];
  for (const x of (Array.isArray(d.decide) ? d.decide : []).filter((y) => y && typeof y.id === "string").slice(0, 12)) {
    let text = null; // null = the words were not read: the copy says "not saved", never an empty card
    const t = parseThreadLink(x.link);
    if (t) {
      try {
        const r = await rowboatFetch({ api: CFG.api, apex: CFG.apex }, `/v1/spaces/${encodeURIComponent(t.space)}/threads/${encodeURIComponent(t.root)}?limit=200`);
        if (r?.ok) { const th = await r.json(), all = [th.root, ...(th.messages ?? [])].filter(Boolean); text = cardText(x, all, livePoll(all, x.polls) ?? all.findLast((m) => m?.poll && x.polls?.includes(m.id)) ?? null) || null; }
      } catch { /* not read: text stays null */ }
    }
    const kind = x.kind === "spec" ? "spec" : "waiting";
    entries.push({ id: `${kind}:${x.id}`, kind, owner: offline.person, private: false, data: { id: x.id, title: x.title, kind: x.kind ?? null, priority: x.priority ?? null, lane: x.lane ?? null, link: x.link ?? null, text } });
  }
  if (!(await offline.keep(entries))) keptAt = 0; // could not keep: try again next time
}

/** A saved card with no signal: its words and the time it was saved, or "Not saved on this phone". */
async function showSaved(id) {
  const box = make("div"), card = (bridge?.decide ?? []).find((x) => x.id === id);
  let r = await offline.read(`spec:${id}`); if (r.state === "none") r = await offline.read(`waiting:${id}`);
  if (r.state === "saved") {
    box.append(make("p", "hint", `Saved ${r.age}. No signal.`));
    box.append(typeof r.data?.text === "string" && r.data.text ? rich(r.data.text) : make("p", "", `${NOT_SAVED}: its text.`));
  } else box.append(make("p", "", r.state === "none" ? `${NOT_SAVED}.` : "Could not read what is saved on this phone."));
  box.append(make("p", "hint", "You can decide when the signal is back."));
  sheet.open(r.data?.title ?? card?.title ?? "Saved card", box);
}

/** A pull request with no signal: what is known, and a grey Merge with its one line. */
function showPullOffline(p) {
  const box = make("div"), merge = make("button", "btn-ghost", "Merge"); merge.type = "button"; merge.dataset.act = "merge";
  box.append(make("p", "", `${p.repo} #${p.pr}`), merge, make("p", "hint", mayAct("merge").line), make("p", "hint", `${NOT_SAVED}: its changes.`));
  greyOut(box, true); sheet.open(`Pull request #${p.pr}`, box, { fit: true });
}

/** Catch me up (runway 286, part 2): your own answer, on your own screen. Reading marks nothing as read. */
export async function catchUpAsk(go, out, text, plain) {
  const show = (t, more) => { text.textContent = t; out.hidden = false; plain.hidden = !more; const l = out.querySelector("#catchup-listen"); if (l) l.hidden = !more || !catchListen || !player?.ok(t); };
  go.disabled = true;
  try {
    const res = await fetch(`${CFG.api}/api/v1/catchup`, { credentials: "include", headers: { accept: "application/json" } });
    const d = res.ok ? await res.json() : null;
    show(typeof d?.text === "string" ? d.text : "Harbor could not read it. That is not the same as nothing changed.", typeof d?.text === "string");
  } catch { show("Harbor could not be reached. That is not the same as nothing changed.", false); }
  go.disabled = false;
}
export async function catchUpSimpler(out, text, plain) {
  plain.disabled = true;
  try {
    const res = await fetch(`${CFG.api}/api/v1/catchup`, { method: "POST", credentials: "include", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ text: text.textContent }) });
    const d = res.ok ? await res.json() : null;
    if (typeof d?.text !== "string") plain.textContent = "Could not make it simpler. Try again.";
    else if (d.same) plain.textContent = d.text; // nothing could be made simpler: say so; the text stays once
    else { text.textContent = d.text; plain.hidden = true; }
  } catch { plain.textContent = "Could not make it simpler. Try again."; }
  plain.disabled = false;
}

async function load() {
  if (!CFG.api) { set("asof", "Harbor app isn't configured (config.js)."); return; }
  try {
    const get = () => fetch(`${CFG.api}/api/v1/bridge`, { credentials: "include", headers: { accept: "application/json" } });
    let res = await get();
    // Signed out on Harbor's side: start the session from this browser's Rowboat sign-in, then try once more.
    if (res.status === 401 && CFG.apex && (await mintSession(CFG.apex))) res = await get();
    if (res.status === 401) { await signedOut(); $("gate").hidden = false; set("asof", "Signed out"); set("b-asof", "Signed out"); return; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    const dropped = waiting.enter(d.youId); if (dropped) toast(`${dropped} ${dropped === 1 ? "item" : "items"} waiting to send for someone else ${dropped === 1 ? "was" : "were"} deleted.`); // never left for the next person
    waiting.flush(); // the signal is back and someone is signed in: what waits goes now
    await offline.enter(d.youId); // a different person from last time: the last person's copies go before this one is shown
    setOffline(false);
    $("gate").hidden = true; document.body.classList.remove("signed-out");
    try { localStorage.setItem(STORE, JSON.stringify(d)); } catch { /* storage off: fine */ }
    render(d);
    loadProgress(); // after the Bridge, so the sign-in is already sorted out
    keepWaiting(d);
  } catch (err) {
    if (err instanceof TypeError || navigator.onLine === false) setOffline(true); // no signal, not a refusal
    let last = null;
    try { last = JSON.parse(localStorage.getItem(STORE) || "null"); } catch { /* none */ }
    if (last) render(last, { stale: true });
    else { set("asof", "Can't reach Harbor. Retrying…"); set("b-asof", "Can't reach Harbor. Retrying…"); }
  }
}

if (typeof document !== "undefined" && document.getElementById("app")) {
  for (const id of ["m-deploy", "m-spend", "m-review", "g-lanes", "g-queue", "g-alerts"]) $(id)?.classList.add("skel");
  if (CFG.org) $("classic").href = `/${CFG.org}`;
  scene = createScene($("sea"), { still: matchMedia("(prefers-reduced-motion: reduce)").matches });
  $("hero-go").addEventListener("click", (e) => { const to = e.currentTarget.dataset.to; if (to.startsWith("#/")) location.hash = to; else if (to !== "decide" || !deck?.open(awake(bridge)?.decide)) $(to).scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); });
  $("catchup-go")?.addEventListener("click", () => { $("catchup-plain").textContent = "Say it simpler"; catchUpAsk($("catchup-go"), $("catchup-out"), $("catchup-text"), $("catchup-plain")); });
  $("catchup-plain")?.addEventListener("click", () => catchUpSimpler($("catchup-out"), $("catchup-text"), $("catchup-plain")));
  $("decide-more").addEventListener("click", () => { allDecide = !allDecide; if (bridge) render(bridge, shown); });
  tick(); setInterval(tick, 15_000);
  waitingScreen = createWaitingScreen({ waiting, sheet: { open: (...a) => sheet.open(...a), fill: (c) => sheet.fill(c), get isOpen() { return sheet.isOpen; } }, line: $("waiting-line"), look: (t) => { if (t) toast(t); } });
  waitingScreen.draw(); setInterval(() => { if (!document.hidden) waiting.flush(); }, 10_000); // retry times are kept in the list: this only asks whether one is due
  $("signout")?.addEventListener("click", () => askBeforeSignOut({ waiting, sheet, signOut: () => { try { localStorage.removeItem(SESSION_KEY); } catch { /* storage off */ } signedOut(); $("gate").hidden = false; } }));
  try { tuckRailOnPhone(innerWidth, localStorage); } catch { /* storage off: the rail just starts docked */ }
  wireBoard();
  sheet = createSheet($("sheet"));
  player = createPlayer({ sheet, el: make });
  addEventListener("pagehide", () => player.stop());
  player.ready().then((l) => { // a phone with no voice shows no button
    const b = $("catchup-listen"); if (!l || !b) return;
    b.addEventListener("click", () => player.open("catchup", "Catch me up", $("catchup-text").textContent));
    catchListen = b;
  });
  if (!readSession()) { for (const k of [STORE, PROGRESS]) try { localStorage.removeItem(k); } catch { /* storage off */ } offline.leave(); } else offline.resume(); // the sign-in has ended: nothing kept is shown, and the database is emptied before it can be read
  addEventListener("storage", (e) => { if (e.key === SESSION_KEY && !e.newValue || e.key === null) { signedOut(); $("gate").hidden = false; } }); // another tab signed out
  addEventListener("offline", () => setOffline(true));
  addEventListener("online", () => { load(); waiting.flush(); });
  if (navigator.onLine === false) setOffline(true);
  showLast();
  if (CFG.api && CFG.apex && CFG.org) {
    spaces = createSpaces({ api: CFG.api, apex: CFG.apex, $, sheet }); spaces.init();
    chat = createChat({ listen: player, api: CFG.api, apex: CFG.apex, org: CFG.org, $, sheet, offline, waiting, read: () => spaces.unread(), decide: async (id) => { await load(); const list = (deck?.left(bridge?.decide) ?? []).filter((x) => x.link), i = list.findIndex((x) => x.polls?.includes(id)); return i >= 0 && deck.open(list, i); } }); chat.init();
    files = createFiles({ api: CFG.api, apex: CFG.apex, org: CFG.org, $ }); files.init();
    catalog = createCatalog({ api: CFG.api, apex: CFG.apex, $ }); catalog.init();
    sprints = createSprints({ api: CFG.api, apex: CFG.apex, $, sheet, offline, off: () => isOff }); sprints.init();
  }
  document.querySelector(".tabs").addEventListener("click", retap);
  for (const b of document.querySelectorAll("[data-find]")) b.addEventListener("click", () => {
    const find = openFind({ sheet, bridge: () => bridge, sprints: () => sprints?.data ?? null, showSprint: (s) => sprints.show(s) });
    if (sprints && !sprints.data) sprints.ready().then(() => find.draw());
  });
  if (CFG.api && CFG.apex && CFG.org) {
    const door = { api: CFG.api, apex: CFG.apex, org: CFG.org, sheet };
    deck = createDeck({ ...door, waiting, later: (id, until) => { if (!bridge) return; const { [id]: _, ...rest } = bridge.later ?? {}; bridge = { ...bridge, later: until ? { ...rest, [id]: until } : rest, back: (bridge.back ?? []).filter((x) => x !== id) }; }, done: () => { if (bridge) render(bridge, shown); setTimeout(load, 1500); } });
    compose = createCompose({ ...door, waiting, who: () => bridge?.youId ?? waiting.person, repos: () => bridge?.repos ?? [] });
    agents = createAgents({ ...door, $, ask: (name) => compose.open("", name) }); agents.init(); $("agents-manage").href = `#/r/${CFG.org}/agents`;
    const settings = createSettings({ ...door, info: { offline, org: CFG.org, you: () => bridge?.you, id: () => bridge?.youId, themed: () => scene?.wake(), changed: () => { progressAt = 0; loadProgress(); } } }), pull = createPull({ ...door, merged: () => load() });
    $("settings-open").addEventListener("click", () => settings.open());
    for (const b of document.querySelectorAll("[data-new]")) b.addEventListener("click", () => compose.open());
    // A card opens in the deck; a pull request opens in the reader. Anything else, and any modified click, goes where it says.
    document.addEventListener("click", (e) => {
      const a = e.target.closest?.("a[href]"); if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || a.dataset.github) return;
      if (a.dataset.item && isOff) { e.preventDefault(); showSaved(a.dataset.item); return; }
      if (a.dataset.item) { const w = awake(bridge), list = deck.left((w?.put ?? []).some((x) => x.id === a.dataset.item) ? w.put : w?.decide).filter((x) => x.link), i = list.findIndex((x) => x.id === a.dataset.item); if (i >= 0 && deck.open(list, i)) e.preventDefault(); return; }
      const p = pullOf(a.href); if (p) { e.preventDefault(); if (isOff) showPullOffline(p); else pull(p, a.href); }
    });
    const shared = sharedText(location.search); // from Android's share sheet, or the New shortcut
    if (shared || new URLSearchParams(location.search).has("new")) { history.replaceState(null, "", location.pathname + location.hash); compose.open(shared); }
  }
  addEventListener("keydown", (e) => { // a keyboard's shortcuts, never while typing
    const typing = e.target.closest?.("input,textarea,select,[contenteditable]");
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); document.querySelector("[data-find]").click(); }
    else if (!typing && !sheet.isOpen && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === "/") { e.preventDefault(); document.querySelector("[data-find]").click(); }
      else if (e.key === "n") { e.preventDefault(); compose?.open(); }
      else if (e.key === "d" && deck?.open(awake(bridge)?.decide)) e.preventDefault();
    }
  });
  startPwa();
  $("frame").addEventListener("load", () => { $("loadbar").hidden = true; });
  addEventListener("hashchange", go);
  go(); if ($("app").hidden && $("builds").hidden) load(); // opened on another screen: learn who is signed in, so what is read can be kept
  setInterval(() => { if (!$("app").hidden || !$("builds").hidden) load(); }, 30_000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
}
